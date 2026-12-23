# Joes-Switcher-Control analysis and CtrlBox porting map

Reference app: [josephw1983/Joes-Switcher-Control](https://github.com/josephw1983/Joes-Switcher-Control/).
CtrlBox baseline: integration branch `ctrlbox` at `5ac9db0` (lane branch `ctrlbox-L12`).

Two kinds of facts are used below and kept separate:

- **Reference facts** come from the research brief supplied for this task. The Joes repo was not re-fetched or executed in this lane, so these are stated as reported.
- **CtrlBox facts** were checked in this worktree by reading the files named in each row. Where code and the research brief differ, the difference is called out under "Deliberately replaced / left out" and "Gaps found while grounding".

## 1. Reference application snapshot

| Aspect | Reported fact |
|---|---|
| Distribution | One self-contained 444 KB HTML file, `switcher-control-UNLOCKED.html` |
| Repo description | "Web Based Control panel for OBS" |
| Runtime requirements | OBS 28+, Edge/Chrome; Chromium for WebHID (Stream Deck) and WebMIDI |
| Source layout | No source tree, no build system, no tests, no CI |
| Licence | No `LICENSE` file; all rights reserved |
| Activity | No releases, no issues; version v1.0.0; latest commit `6cef507` dated 2026-12-07 |
| Page modes | `?switcher`, `?tally=NAME`, `?output=1`, `?titler`, `?mapper`, `?license` |
| Embedded config | `window.SC` with a placeholder licence-worker URL and `pro:false` |
| Bundled libraries | `@elgato-stream-deck/webhid` and core (MIT) |

## 2. Feature inventory and CtrlBox mapping

Status legend: **ported** (same job, CtrlBox implementation), **adapted** (same job, different mechanism/scope), **not ported** (deliberately absent).

| Reference feature | CtrlBox status | Where it lives in CtrlBox | Notes / grounding |
|---|---|---|---|
| ATEM PREVIEW / PROGRAM buses | ported | `js/views/SwitcherPane.js`, `js/obs/ObsState.js`, `js/actions/obsAdapter.js` (`scene.preview`, `scene.program`), `js/surface/SurfaceStore.js` seed tiles `PVW`/`PGM` | Switcher pane renders both buses, bus click sends preview or program depending on Studio Mode; actions call `SetCurrentPreviewScene` / `SetCurrentProgramScene`. Surface seed starts with PVW/PGM scene tiles. |
| CUT / AUTO / selected transition | ported | `js/views/SwitcherPane.js`, `js/obs/Switcher.js`, `js/actions/obsAdapter.js` (`switcher.cut`, `switcher.auto`, `transition.set`) | `switcher.auto` calls `TriggerStudioModeTransition`. `switcher.cut` calls `TriggerHotkeyByName` for the OBS stock quick-transition `OBSBasic.QuickTransition.1` (hotkey name is configurable). Pane CUT calls `Switcher.cut()` (`GetCurrentPreviewScene` → `SetCurrentProgramScene`). |
| `s:ff` transition rate, 50–20000 ms clamp | ported | `js/views/SwitcherPane.js`, `js/obs/Switcher.js` (`parseRate`, `clampDurationMs`), `js/actions/obsAdapter.js` (`transition.duration`) | `parseRate` reads `seconds:frames` at a configured fps; `clampDurationMs` clamps to 50..20000 ms (default 300). Pane rate input commits via `SetCurrentSceneTransitionDuration`; `m:ss` is explicitly not treated as seconds. |
| Draggable T-bar that snaps back on program change | ported | `js/views/SwitcherPane.js` T-bar range, `js/obs/Switcher.js`, `js/surface/tiles/TbarTile.js`, action `switcher.tbar` | Pane T-bar resets when released and when a program-change/state event arrives; action sends `SetTBarPosition` with `position` and `release`. |
| FTB toggle to black scene | adapted | Pane: `SwitcherPane._toggleFtb()` → `Switcher.ftbToggle()` (default `blackScene = 'Black'`, restores previous program). Surface action: `switcher.ftb` triggers OBS stock hotkey `OBSBasic.QuickTransition.3`. | `js/core/Settings.js` still carries a legacy `ftbScene` field, but grep shows no runtime reader outside `Settings.js`; the pane black scene name is only the `Switcher` constructor option (base passes none, so `'Black'`). |
| Studio Mode toggle | ported | `js/views/SwitcherPane.js`, `js/obs/Switcher.js` (`studioToggle`), action `studio.toggle`, feedback `studio.enabled`, Remote hotkey `S` | `GetStudioModeEnabled` / `SetStudioModeEnabled`; pane button reads state. |
| DSK 1/2 via Exeldro downstream-keyer `CallVendorRequest` | ported | `js/obs/Dsk.js`, `js/views/SwitcherPane.js` DSK section, `js/actions/obsAdapter.js` (`dsk.on`, `dsk.off`, `dsk.toggle`), feedback `dsk.active` | Vendor name `downstream-keyer`; `get_downstream_keyers` / `get_downstream_keyer` / `dsk_get_scene` etc. through `CallVendorRequest`; `VendorEvent` `dsk_scene_changed` updates state. DSK buttons are built from returned list, so count is not hard-coded to 2; section is hidden when probe fails/unavailable. |
| Preview/program monitors (fps default 8, width 320, 0 = off) | ported | `js/obs/Monitors.js` (`MonitorPoller`), `js/surface/tiles/MonitorTile.js`, `js/surface/SurfaceApp.js` (`syncMonitors`), `js/views/ShowPanel.js` | `GetSourceScreenshot` polling, at most one request in flight, fps capped at 10 (default 8), width default 320. Show dialog allows fps 0–10 (0 disables) and width 80–1280. Live polling only exists in Surface **Run** mode while mounted; tile accepts `program`, `preview`, or a named source and keeps placeholder/static image otherwise. |
| Layers panel (scene item show/hide) | ported | `js/views/LayersPane.js` (Remote), action `sceneItem.enabled`, feedback `sceneItem.enabled` | Lists program scene items (plus preview scene in Studio Mode) with `GetSceneItemList` and toggles via `SetSceneItemEnabled`; refreshes on program/preview/studio and scene-item events. |
| Status bar (CPU, FPS, render lag, disk, bitrate, dropped, clock, show timer) | adapted | `index.html` status bar, `js/views/ShowPanel.js` (`cb_show_btn` / `cb_show_panel`), `js/WebRemote.js` render/status code, `js/obs/Stats.js`, `js/obs/ShowTimer.js`, tile `status` + `stats.*` feedback | Existing Remote status bar shows CPU, frames (fps %, skipped), stream, record, vcam, outputs, checklist, clock. CtrlBox adds `cb_stats` Lag/Disk/Bitrate/Dropped from `StatsPoller`, `cb_timer` from `ShowTimer` (visibility gated by `settings.showTimer.enabled`), and a read-only `status` tile for arbitrary numeric/text feedback with warn/crit thresholds. Note the timer is a local show clock, not OBS's output timer. |
| Audio mixer + media tabs | adapted | Remote audio list inherited from original (`js/WebRemote.js`, `js/SourceAudio.js`, `js/Sliders.js`, `js/VUMeter.js`), surface `fader`/`knob`/`meter`/`media` tiles, action `media.action` | Remote keeps the list-style mixer (mute, volume, meters, filters, source properties); it is not a tabbed audio/media panel. Surface provides `MediaTile` and `media.action` (`play`/`pause`/`restart`/`stop`/`next`/`previous`) plus fader/knob/meter tiles. |
| Tally + `?tally=NAME` | ported | `js/views/TallyView.js`, `js/base.js` (`modeParams` / `pickMode`), `js/WebRemote.js` (`set_mode`), `js/keys.js` | `?tally=NAME` forces tally mode; no name (or `?mode=tally`) gives the multi/both-bus view. States include program (red), preview (green), both, idle, multi, no-signal; disconnect renders neutral "No signal". Tally is URL/param only — status bar tabs expose Remote and Surface. |
| GO LIVE two-click, REC, STILL (PNG), AUX projector | adapted | Actions `stream.toggle` (default confirm `twoClick`; gate arms 3000 ms), `record.toggle`, `record.pause`, `replay.save`, `vcam.toggle`, `screenshot.save`, `projector.open`; Remote clickable stream/record status items; surface seed STREAM/REC toggles | "STILL" is the `screenshot.save` action (`SaveSourceScreenshot`, default format `png`, needs a directory via param or `settings.screenshotDir`; no dedicated STILL button/action). AUX projector is `projector.open` with target source/program/preview/multiview and optional `monitorIndex` (`-1`/omitted = windowed). |
| AUTOPILOT (timed, optional wait for media end) | ported | `js/obs/Autopilot.js`, `js/views/ShowPanel.js` Start/Stop + dwell/`waitMediaEnd`, settings `autopilot`; action `autopilot.start` / `autopilot.stop` | Show dialog runs a client-side autopilot cycling the current scene list on a dwell timer, optionally waiting for `MediaInputPlaybackEnded` with a 30 s safety cap (`maxWaitMs` default 30000). Separately, actions `autopilot.start/stop` trigger OBS hotkeys (`CtrlBox.Autopilot.Start/Stop`) for macro-based setups. |
| Stream Deck direct WebHID | ported | `js/input/StreamDeck.js`, `vendor/streamdeck-webhid.mjs`, `js/base.js` (`cb_streamdeck_btn`), `SurfaceApp.triggerTileIndex` | Vendored `@elgato-stream-deck/webhid` bundle with lazy import; `requestStreamDecks()` needs a user gesture, `getStreamDecks()` reopens previously granted devices. Fallback `navigator.hid` decodes gen2 key reports only. Row-major tile order maps key index to active page tiles. |
| MIDI learn mode | ported | `js/input/Midi.js`, `js/surface/Inspector.js` (MIDI Learn panel), `js/base.js` MIDI wiring, tile `input.midi` schema | WebMIDI note/CC learn (default 15 s timeout, rejects on cancel/detach; note-on velocity 0 ignored as note-off). Binding persists on `tile.input.midi = { channel, type, number }`; trigger calls `SurfaceApp.triggerTile` (refused in Edit mode). |
| LOCK | ported | `js/core/Settings.js` `lock`, WebRemote `cb_btn_lock`, `ActionRegistry` LOCK gate, `SurfaceApp.setLocked`, status sync | Global lock refuses lockable tile actions and disables Edit until unlocked. Per-tile `safety.lockable` controls lockability; defaults mark `button/toggle/fader/knob/tbar/meter/label/status/...` non-lockable and `scene` lockable per `schema.js`. It is a UI guard, not authentication. |
| SETTINGS export/import | adapted / partial | `js/surface/PageBar.js` Import / Export JSON + "New page from dashboard…", `js/surface/SurfaceStore.js` `pageFromDashboard`, `js/core/Store.js` versioned persistence | CtrlBox exports/imports the **surface document** (profiles/pages/tiles) as JSON with ID dedupe; it does not expose a settings-blob export/import button. `wr_view` can be imported as one new surface page. |
| Hotkeys `1–0` / `Shift+1–0` / `Space` / `Enter` | adapted | `js/input/Hotkeys.js` (Remote), `js/surface/GridInteractions.js` (Surface), `js/surface/Palette.js` | Remote defaults: `1..9,0` scenes (Shift forces program instead of studio preview), `T` transition (studio mode), `S` studio mode, `F` fullscreen; editable targets and ctrl/alt/meta chords ignored. Surface Edit: arrows move, Shift+arrows resize, Delete/Backspace delete, Escape deselect, Enter open, Ctrl/Cmd+D duplicate, Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo. Palette items add on click, Enter, or Space. There is no global Space/Enter mapping in Remote. |
| Undo/redo | ported (Surface) | `js/surface/History.js`, `js/surface/PageBar.js`, `SurfaceApp` `history.begin/commit` | History depth default 100; one drag/resize gesture is one step; PageBar Undo/Redo buttons and keyboard shortcuts; delete shows an undo toast. Remote list edits are not part of this History. |
| Right-click menus (create sources, rename scene) | not ported | — | No `contextmenu` handlers create sources or rename scenes (`grep` finds only inherited row-drag/alt-arrow handling and context menus used for forcing a scene to program). These destructive/collection-editing shortcuts are deliberately omitted. |
| Resizable layout with Set Default / Reset | replaced | Surface builder + `js/surface/PageBar.js` profiles/pages + `js/surface/Grid.js`/`GridInteractions.js` + `History` | CtrlBox replaces freeform resizable presets with persisted surface documents (`ctrlbox.surfaces`): explicit grid (default 12 cols, rowH 64, gap 8), drag/resize snap, profiles/pages, undo/redo, Import/Export. No "Set Default/Reset layout" action was found. |
| Hide by prefix | ported | `js/WebRemote.js` `hide_by_prefix` + prefix panel; `js/ViewState.js` `matchPrefix`, hidden keys, `wr_view` persistence | Trimmed case-insensitive display-name prefix; unknown/blank names never match. Persisted by UUID keys (fallback name keys only when OBS supplies no UUID). |
| Scene links by name (fragile on rename) | replaced | `js/ViewState.js` (UUID-only document), `js/keys.js`, `js/actions/obsAdapter.js` (UUID preferred, name fallback accepted) | View state/hidden order is keyed by `sceneUuid`/`inputUuid` so renames do not reshuffle or re-show rows. Action params still accept `sceneName`/`sourceName` etc. as fallback (needed for manual config and older data); UUID is preferred when present. Tally target matching accepts name or uuid (`TallyView.classifyTally`). |
| Licensed add-ons Titler and Mapper | not ported | — | No Titler (lower thirds/crawls/countdowns/browser source), Mapper (corner-pin/mesh/edge blend/multi-projector), licence gating, licence server, or 14-day grace exists in CtrlBox. Only MIT bundles vendored are `obs-websocket-js` and `streamdeck-webhid` plus their licence files. |

## 3. Reliability and stability comparison

| Area | Reference (reported) | CtrlBox (code-checked) |
|---|---|---|
| Reconnect | Fixed 3 s retry; `ws.onerror` no-op; 5 s request timeout; `onclose` clears state | `js/WebRemoteConnection.js`: exponential backoff `RECONNECT_BASE_DELAY = 1000` ms doubling to `RECONNECT_MAX_DELAY = 30000` ms; manual disconnect suppresses reconnect; lifecycle events and reidentify support. |
| Action timeout | 5 s request timeout | `js/actions/ActionRegistry.js`: `ACTION_TIMEOUT_MS = 8000`; each adapter run raced against timeout and reports timeout result. |
| Error handling | Guarded `JSON.parse`; DSK detection by brittle error-string match | Guarded storage parsing with `*.broken` backup and future-version read-only handling (`Store.js`, `ViewState.js`); schema validation returns issues and keeps unknown tile types as `inert` instead of dropping (`schema.js`); DSK probe uses vendor availability and hides section when unavailable (`Dsk.js`, `SwitcherPane.js`). Adapter errors are normalized to `{ ok:false, error }`. |
| Credentials | Plaintext password in `localStorage` and URL query | `js/core/Credentials.js`: URL `?host=&port=&password=` overrides are read once and scrubbed via `history.replaceState`; password defaults to `sessionStorage`; opt-in "remember" writes it to `localStorage` (still plaintext, not encrypted). Host/port persist in local storage. |
| Confirmation / lock | Two-click GO LIVE; LOCK | Confirm gates: `twoClick` arms 3000 ms, `hold` requires 600 ms; global `settings.lock` + per-tile `lockable` gate in `ActionRegistry.run`; Edit disabled while locked. |
| Tests / CI | No tests, no CI | `npm run check` (syntax check + `test/viewstate.mjs` + unit runner across 30+ unit files) and `npm run smoke` (headless Chrome DOM smoke, requires `OBS_PASSWORD`; read-only unless `SMOKE_SCENE`, restores scene and reports unconfirmed restore). This lane verifies `npm run check`; smoke was not run here because it needs OBS credentials/Chrome. |
| External dependency | Add-ons require external Cloudflare Worker licence server | Core has no licence server. Optional local Node server (`server/ctrlbox-server.mjs`) is zero-dependency, serves static UI, allowlists proxy endpoints, confines roots, caps bodies/timeouts, and requires a token when binding LAN (`--lan`). HTTP endpoints via `direct` do not need the server; `via:'proxy'` does and health-checks `/api/health`. |

## 4. Efficiency comparison

| Concern | Reference (reported) | CtrlBox (code-checked) |
|---|---|---|
| State updates | Event-driven state | Event-driven `ObsState` from obs-websocket events + explicit `refresh()` hooks; feedback hub subscribes only active tile bindings and unsubscribes on teardown. |
| High-volume meter events | Per-tab subscription; `InputVolumeMeters` requested only on audio tab through Reidentify (op 3) | `js/obs/Subscriptions.js` `EventDemand`: base mask excludes `InputVolumeMeters`; `want('InputVolumeMeters')` ref-counted demand sent through `reidentify`; base.js holds it in Remote mode or when Surface meter tiles demand it. |
| Monitor polling | fps/width tunable, 0 disables | Per-tile `MonitorPoller` in Surface Run mode only; one request in flight; pauses on hidden document; fps ≤ 10, default 8; width 80–1280 default 320; fps 0 disables polls (`MonitorTile.js`). |
| Timers / status polls | `setInterval` polling for status/timers | `StatsPoller` (`js/obs/Stats.js`) for stats/output polling, `ShowTimer` tick interval, Remote clock interval; `Autopilot` dwell timers and media-end event wait. |
| Delivery/build | Single 444 KB HTML file, zero-install, no build | No build step; static ES modules + `index.html`; vendored browser bundles (`obs-ws.global.js`, `streamdeck-webhid.mjs`); optional zero-dependency Node 24 server for HTTP proxy/CORS. |

## 5. Deliberately replaced / left out

1. **Name-based scene linking replaced by UUID keys.** View state (`wr_view`) is keyed by `sceneUuid`/`inputUuid`; `matchPrefix` and hidden ordering use those keys. Name fallbacks (`scene-name:`/`input-name:`) exist only when OBS provides no UUID, and action params still accept names for manual configuration.
2. **Resizable layout presets replaced by the Surface builder.** Profiles/pages, explicit grid, drag/resize keyboard editing, history, import/export, dashboard import.
3. **Right-click scene-collection editing omitted.** No create-source or rename-scene context menus; source operations stay in OBS or the existing source property panels.
4. **Licensed Titler/Mapper add-ons not ported.** No web-licence worker, no `pro` flag/grace period; those features live outside CtrlBox.
5. **Reliability improvements.** Exponential backoff (existing `WebRemoteConnection`), 8 s action timeout, allowlist proxy with server-side tokens, credential storage defaulting to session scope, schema validation/inert unknown tiles, confirm gates (two-click/hold), lock gate, and unit/smoke test scripts.
6. **Settings export/import is surface-document scope.** The original app's settings export/import was not copied as a settings-blob UI; PageBar exports/imports the surface document and imports a `wr_view` dashboard as a page.

## 6. Gaps / claims checked but not implemented as stated

- `settings.ftbScene` exists in `Settings` defaults/migration but has no runtime reader; the Remote pane FTB uses `Switcher.blackScene` default `'Black'`.
- There is no dedicated "STILL" action; use `screenshot.save` (`SaveSourceScreenshot`, default PNG).
- `autopilot.start/stop` actions are OBS hotkey triggers; the Show dialog's Start/Stop drives the client-side `Autopilot` class instead.
- Tally mode has no status-bar tab button; reach it by `?mode=tally` or `?tally=NAME`.
- Surface "New page from dashboard…" reads `localStorage['wr_view']` and copies it as a page; it does not live-link the dashboard.
- `npm run smoke` was not executed in this lane; all static claims above were read from source. Reference-app claims remain as reported by the research brief.
