# HTTP endpoint presets

Static presets for local API-controlled apps. Each preset is `{ id, name, endpoint, actions, feedback }`.
`endpoint` has the shape accepted by `js/actions/httpAdapter.js` and `settings.endpoints`
(`id`, `name`, `baseUrl`, `via: 'proxy'|'direct'`, optional `healthPath`, `pollMs`).
Every `action` is `{ name, action: { adapter: 'http', type: 'request', params: { endpoint, method, path, body? } } }`;
every `feedback` is `{ name, binding: { adapter: 'http', type: 'poll', params: { endpoint, path, jsonPath, everyMs } } }`.
The Endpoints panel ("Import preset") registers `endpoint` in `settings.endpoints`; preset actions
can then be chosen when binding an HTTP action and picking the endpoint by id. Paths may contain
`{{var}}` placeholders (e.g. `{{id}}` from `settings.vars` or runtime vars).

| Preset | Endpoint id | Base URL | Health path | Notes |
|---|---|---|---|---|
| `shockbox` | `shockbox` | http://127.0.0.1:8972 | `/health` | Wall cmd/live/settings, notifications build/live, dialogs build/live, schedule run (`POST /api/schedules/{{id}}/run`); feedback polls `/api/wall/state` and `/health`. |
| `ledwall` | `ledwall` | http://127.0.0.1:8971 | `/api/stream` | Harness default port 8971; the original `server.py` default was 8080 — change `baseUrl` if you run that server. Actions: `POST /api/settings`, `GET /api/stream`. |
| `shutterbox` | `shutterbox` | http://127.0.0.1:47822 | — | `POST /` with `{"cmd": "status"|"next"|"set"|"vcam"|"capture"|"previews"|"panel.open"}`. **The proxy endpoint config must inject the ShutterBox `ControlToken` header server-side** (e.g. in `ctrlbox.server.json`); never put the token in a client preset. |
| `jockeybox` | `jockeybox` | http://127.0.0.1:17890 | `/state` | `POST /sounds/{{id}}/play`, `POST /stop-all`, feedback `GET /state`. **`X-JockeyBox-Token` must be set server-side in `ctrlbox.server.json`**; never in a client preset. |

All four presets use `via: 'proxy'`, so they require the CtrlBox local server (`/api/health`) to be
running. When it is not, the Endpoints panel marks them unavailable.
