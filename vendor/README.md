# Vendored client

- Package: `obs-websocket-js`
- Version: `5.0.8` (exact)
- File: `dist/obs-ws.global.js`
- Source: https://cdn.jsdelivr.net/npm/obs-websocket-js@5.0.8/dist/obs-ws.global.js
- sha256: `4389e834e49f8eb73d79460b696ef0886c19f3755463ce1f7db85bd9b9d03343`

The browser bundle is checked in because this repo has no build step: `index.html` loads it
as a classic script and the app uses the global `OBSWebSocket` (plus `OBSWebSocket.EventSubscription`).
License: MIT, see `obs-websocket-js.LICENSE`.

## Stream Deck WebHID bundle

- Package: `@elgato-stream-deck/webhid`
- Version: `7.9.0` (exact)
- File: `streamdeck-webhid.mjs`
- Source: https://esm.sh/@elgato-stream-deck/webhid@7.9.0/es2022/webhid.bundle.mjs
- sha256: `b2710326e5c4e591777d71d35ce03c4bcf7937a68bb3d89a8e00cf87402f5372`
- Size: 105129 bytes
- External imports: none (`grep -n '^import\|from"' streamdeck-webhid.mjs` returns nothing; the
  bundle is self-contained). Use the `/es2022/webhid.bundle.mjs` path — the `?bundle` URL on
  esm.sh serves only a re-export stub.
- License: MIT, see `LICENSE-streamdeck.txt`. esm.sh appends its own bundled   license notices (unenv buffer/ieee754) at the end of the file; keep them.

Loaded lazily from `js/input/StreamDeck.js` only when WebHID is available. Exports used:
`requestStreamDecks()`, `getStreamDecks()`; devices emit `'down'` / `'up'` with a key
descriptor carrying `index`, and expose `setBrightness(percent)`.
If the bundle fails to load, the Stream Deck input falls back to direct `navigator.hid`
(gen2 key reports only: report id 1, `data[0] == 0x00`, key k at `data[3 + k]`).
