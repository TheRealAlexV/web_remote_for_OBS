# CtrlBox local server

Zero-dependency Node server (Node 24 built-ins only) that serves the CtrlBox
static UI and exposes an allowlisted HTTP proxy so the browser UI can talk to
local control services without CORS or mixed-content issues.

## Usage

```sh
node server/ctrlbox-server.mjs [options]
```

| Option | Default | Meaning |
|---|---|---|
| `--port N` | `8123` | Listen port. `0` picks a free port. |
| `--root DIR` | repository root (parent of `server/`) | Static file root. |
| `--config FILE` | `server/ctrlbox.server.json` | Server config JSON. Missing default config is allowed (empty endpoint list). |
| `--lan` | off | Bind `0.0.0.0` instead of `127.0.0.1`. Requires a token. |
| `--token T` | `config.token` | API token; overrides the config value. |
| `-h`, `--help` | | Show help. |

On startup the server prints:

```
ctrlbox-server listening http://127.0.0.1:8123
```

Copy `server/ctrlbox.server.example.json` to `server/ctrlbox.server.json` and
edit it locally. The real config is git-ignored because it may hold app tokens
in `headers`.

### Config schema

```json
{
  "port": 8123,
  "token": null,
  "endpoints": [
    {
      "id": "shockbox",
      "name": "ShockBox",
      "baseUrl": "http://127.0.0.1:8972",
      "headers": {},
      "healthPath": "/health"
    }
  ]
}
```

- `baseUrl` must be `http://` or `https://`; anything else refuses to start.
- `headers` are server-side headers (e.g. app tokens) sent on every proxied
  request and they override any client-supplied header of the same name.
- `token` is `null`/absent for loopback-only use, or a non-empty string.

## Endpoints

| Method | Path | Auth | Response |
|---|---|---|---|
| `GET` | `/api/health` | public | `{ "ok": true, "name": "ctrlbox-server" }` |
| `GET` | `/api/endpoints` | token if configured | `{ "endpoints": [{ id, name, baseUrl, via: "proxy", healthPath? }] }` — never headers or tokens |
| `POST` | `/api/proxy/:endpointId` | token if configured | upstream status, content-type and body verbatim |
| `GET`/`HEAD` | `/*` | public | static files from `--root` (`/` → `index.html`, directory → `index.html`, traversal blocked) |

Proxy request envelope (JSON body):

```json
{
  "method": "POST",
  "path": "/api/action",
  "query": { "fast": "1" },
  "headers": { "x-request-id": "abc" },
  "body": { "value": 42 }
}
```

- `path` must be relative (start with `/`, no scheme, no host, no `..`
  segments, no `?`/`#`). Query goes in `query` (object or string).
- Method defaults to `GET`; allowed: GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS.
- `body` may be a string (sent as-is) or an object/array (JSON-encoded, with
  `content-type: application/json` if not supplied).
- Proxy request bodies are capped at 1 MiB; upstream responses at 8 MiB;
  upstream requests time out after 15 s (504).
- Unknown endpoint id returns `404 { "error": ... }`.

Token (when configured) is accepted as either:

- `Authorization: Bearer <token>`
- `X-CtrlBox-Token: <token>`

Missing or wrong token on a protected endpoint returns `401 { "error": "unauthorized" }`.
`/api/health` is intentionally public so the client can detect the server
before it knows whether a token is required.

## Client server detection

The CtrlBox UI probes `GET /api/health` on the configured server origin (for
example `http://127.0.0.1:8123/api/health`). A `200` response whose JSON has
`ok: true` and `name: "ctrlbox-server"` means the local server is up; the UI
then calls `GET /api/endpoints` (sending the token if it has one) and routes
service calls through `POST /api/proxy/:id`.

## Security model

- **Loopback by default.** Unless `--lan` is passed, the server binds
  `127.0.0.1` only.
- **`--lan` requires a token.** Passing `--lan` without `--token` or
  `config.token` exits non-zero with a clear error.
- **Allowlisted proxy.** The proxy only targets endpoints declared in the
  server-side config. Client input never selects a host: `path` must be
  relative and the final URL origin must equal the configured `baseUrl`
  origin, blocking absolute-URL SSRF. Non-http(s) base URLs are rejected at
  startup.
- **Secrets stay server-side.** `config.headers` (app tokens) are merged in the
  server and override same-name client headers. `/api/endpoints` never returns
  headers or tokens. Client `Authorization` and `X-CtrlBox-Token` headers are
  stripped before forwarding upstream.
- **Bounded resources.** Envelope size, upstream response size and upstream
  timeout are capped.
- **Static root confinement.** File paths are resolved under `--root`; `..`
  traversal attempts get `403`.
