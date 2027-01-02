# Production deployment

EduOS is a **single long-running Node.js process** (Express + WebSocket) with
local uploaded files, in-process background timers and an in-memory login rate
limiter. It is **not** a serverless app. That shapes both hosting and process
management.

## Recommended hosting

### Best overall: one small Ubuntu LTS VPS + Caddy

- **Spec:** 2 vCPU / 4 GB RAM / 60–80 GB SSD is enough for a school.
- **OS:** Ubuntu 24.04 LTS.
- **Reverse proxy / TLS:** [Caddy](https://caddyserver.com/) — automatic HTTPS
  and WebSocket proxying with a five-line config.
- **Database:** MongoDB on the same host (simple) or MongoDB Atlas (managed,
  off-machine backups). Keep the database reachable only by the app.
- **Files:** `server/uploads` on a persistent disk, included in backups.
- **Process manager:** `systemd` (or PM2) running **exactly one instance**.
- **Providers:** DigitalOcean, Hetzner, Linode, Contabo or any local provider
  with an Ubuntu VPS in a region close to the school. Choose a region with the
  best latency to Ethiopia (often Europe or South Africa).

### Alternative: school mini-PC + Cloudflare Tunnel

If most traffic is on the school LAN, a small Ubuntu mini-PC at the school
(running Caddy + Node + MongoDB) gives the lowest latency and keeps working
during internet outages for LAN clients. Add **Cloudflare Tunnel** (or ngrok)
for remote parents/students without opening router ports. Put the PC on a UPS.
Either way, keep one Node process.

### Managed option: Railway or Render with a persistent volume

Railway or Render can host the Node process and a persistent disk for
`server/uploads`, paired with MongoDB Atlas. They support WebSockets and
long-running processes, but choose a plan that does **not** sleep/spin down.
Avoid Vercel, Netlify, Cloudflare Pages Functions or other serverless/edge
platforms: this app needs WebSockets, persistent disk uploads, in-process
timers and a single in-memory rate-limit/nonce store.

### Split frontend + API (Vercel + Render)

If the browser app is on Vercel and the API is on Render, configure the API
service environment:

```env
# Exact browser origin(s) allowed to call the API. Comma-separated previews are supported.
FRONTEND_URL=https://your-app.vercel.app
CORS_ORIGINS=https://your-app.vercel.app,https://your-preview.vercel.app

# Render blocks outbound SMTP ports (25, 465, 587), so Gmail SMTP cannot work there.
# Use an HTTPS email API instead (MAIL_FROM must be a verified sender/domain):
RESEND_API_KEY=re_...
# or
BREVO_API_KEY=xkeysib-...
EMAIL_TRANSPORT=resend   # optional: resend | brevo | smtp
```

Auth cookies are automatically issued `SameSite=None; Secure` when the request
comes from a different site, so sessions survive page refreshes across origins.
The client also sends the bearer token as a fallback. Set `CORS_ORIGINS` to the
exact Vercel URL shown in the browser's address bar.

## Production requirements

### 1. Build the client

The server serves `client/dist` on the same origin as `/api` and `/ws`.

```bash
cd client
npm ci
npm run build
```

### 2. Generate private server secrets

Do this once per deployment. Never commit `server/.env` or reuse the public
development fallback.

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
```

Set in `server/.env`:

```env
NODE_ENV=production
PORT=8080
HOST=127.0.0.1
MONGODB_URI=mongodb://127.0.0.1:27017/srms

JWT_SECRET=<private random value>
CARD_SIGNING_SECRET=<private random value>
AI_KEY_ENCRYPTION_SECRET=<private random value>
OTP_SECRET=<private random value>

# HTTPS deployment: leave Secure cookies on.
COOKIE_SECURE=true

# Only for proctored desktop exams: refuse browser exam endpoints and require
# the shell's HMAC key. Enter the same key in Exam Center --setup.
EXAM_SHELL_REQUIRED=1
EXAM_SHELL_KEY=<private random value, shared with lab PCs>

# Public HTTPS origin used for email links, payment callbacks and CORS.
# Or put it on the single non-comment line in PUBLIC_URL.txt.
PUBLIC_URL=https://exam.your-school.example
```

Notes:

- Production refuses missing/weak secrets and the public development fallback
  values. Rotating `JWT_SECRET` logs everyone out. Rotating
  `AI_KEY_ENCRYPTION_SECRET` makes previously stored school AI provider keys
  need re-entry.
- `COOKIE_SECURE=false` is only for a deliberately plain-HTTP LAN deployment.
  Prefer HTTPS. Browsers accept Secure cookies on `http://localhost`, but not
  on `http://192.168.x.x`.
- Behind a same-host reverse proxy/tunnel, the app trusts `loopback` proxy
  headers automatically in production so login rate limits are per client. If
  the proxy runs on another machine, set `TRUST_PROXY=1` (or the exact proxy
  IP/CIDR).
- Keep the Node process bound privately (`HOST=127.0.0.1`) when Caddy handles
  public traffic, or firewall port 8080 so only the proxy can reach it.

### 3. Caddy reverse proxy

```caddyfile
exam.your-school.example {
    encode gzip
    reverse_proxy 127.0.0.1:8080
}
```

Caddy obtains and renews TLS certificates automatically and forwards
WebSockets. Point the school's DNS `A`/`AAAA` record at the server and allow
inbound TCP 80/443 only.

### 4. systemd service

Example `/etc/systemd/system/eduos.service`:

```ini
[Unit]
Description=EduOS server
After=network.target mongod.service

[Service]
Type=simple
User=eduos
WorkingDirectory=/opt/eduos/server
EnvironmentFile=/opt/eduos/server/.env
ExecStart=/usr/bin/node src/index.js
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl enable --now eduos
curl https://exam.your-school.example/api/health
```

### 5. Backups

Back up both the database and uploaded files off the machine:

```bash
mongodump --uri="$MONGODB_URI" --archive=/backups/eduos-$(date +%F).gz --gzip
tar -czf /backups/uploads-$(date +%F).tar.gz -C /opt/eduos/server uploads
```

Keep at least 14 daily copies off-site (encrypted object storage or another
site). Test a restore before an exam term begins.

### 6. Desktop Exam Center rollout

- Rebuild/reinstall from the signed installer in `desktop/dist`.
- The shell uses the hosted Vercel client
  `https://school-management-system-beta-umber.vercel.app/` and its hosted API
  by default, so no server URL setup is needed. Run `--setup` only to enter the
  server's `EXAM_SHELL_KEY` or to point at a self-hosted server; verify the
  health check passes.
- Outside exams the shell acts as a normal web window with the whole site
  available; when a paper opens, every other route and app is locked until the
  paper is submitted.
- Configure `--config` with the admin password and camera/kiosk policy.
- Follow `desktop/docs/deployment-checklist.md` (camera indicator light, power
  loss, offline, kiosk, multi-monitor, rollback) on the real lab PCs.
- Installer signing: a production installer should be signed with the school's
  code-signing certificate before rollout.
