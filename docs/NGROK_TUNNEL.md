# Running EduOS through ngrok

One public URL serves the whole app. The browser only ever talks to Vite; Vite
forwards API calls, uploaded files and the realtime socket to the Express server.
Nothing in the frontend points at `localhost:8080`, so the same build works on
your machine, on a LAN IP and behind a tunnel.

```
browser ──https──▶ ngrok ──▶ Vite :5173 ──┬── /api      ──▶ Express :8080
                                          ├── /uploads  ──▶ Express :8080
                                          └── /ws (ws)  ──▶ Express :8080
```

## 1. Start the app

```powershell
npm run dev        # starts the API (:8080) and Vite (:5173) together
```

## 2. Start the tunnel

```powershell
npm run ngrok      # ngrok http 5173
```

With a reserved/static domain, name it so the hostname is stable:

```powershell
ngrok http --url=https://perfectly-aware-compost.ngrok-free.dev 5173
```

## 3. Tell the app the hostname

Only one value to keep in sync — the hostname ngrok prints (no scheme):

- `client/.env` → `NGROK_HOST=` (Vite must accept the tunnel's `Host` header).
- `PUBLIC_URL.txt` → the full `https://...` URL (payment callbacks, email links,
  CORS). Leave it blank to fall back to localhost defaults.
- Restart `npm run server` after changing `PUBLIC_URL.txt`.

More than one tunnel name can be listed in `NGROK_HOST` as a comma-separated
list; `allowedHosts` never falls back to `true`.

## What was changed for this to work

| File | Change |
| --- | --- |
| `client/.env` | `VITE_API_URL` is empty (same-origin) + `NGROK_HOST` / `VITE_PROXY_TARGET` |
| `client/vite.config.js` | dev proxy for `/api`, `/uploads`, `/ws` (`ws: true`) and an env-driven `allowedHosts` allow-list |
| `client/src/api.js` | same-origin WebSocket connects to `/ws` on the page origin |
| `server/src/config/publicUrl.js` | the `NGROK_HOST` origin is also accepted by CORS |
| `PUBLIC_URL.txt` | points at the current ngrok URL |

## Why the old setup failed through ngrok

- The browser read `VITE_API_URL=http://localhost:8080`, so on the visitor's
  machine `localhost` meant *their* computer — connection refused.
- The page was `https://…ngrok…` but the request was `http://…`, which browsers
  block as mixed content.
- Vite had no proxy, so a relative `/api` call hit the SPA fallback and returned
  HTML instead of JSON.

## Verifying

```powershell
# API through the tunnel (should be JSON, not the SPA HTML)
curl https://perfectly-aware-compost.ngrok-free.dev/api/health

# locally, through the Vite proxy
curl http://localhost:5173/api/health
```

Then sign in through the ngrok URL and confirm a live feature (chat, exam live
monitor or the call overlay) connects — that exercises the `/ws` proxy.
