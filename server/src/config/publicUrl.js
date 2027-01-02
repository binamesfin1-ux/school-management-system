// One obvious place to publish the app: paste the public URL your tunnel/host
// gives you into PUBLIC_URL.txt at the repo root (or set the PUBLIC_URL env
// var). The server reads it here and reuses it for payment callbacks, email
// links and CORS, so switching tunnel URLs is a one-line edit instead of
// touching several .env keys.
//
// Precedence: PUBLIC_URL env var > PUBLIC_BASE_URL env var > PUBLIC_URL.txt.
// The file is re-read on demand, so a value pasted while the server is running
// is picked up by the CORS check without a restart (regenerate callbacks/links
// by restarting so the derived env keys refresh).

const fs = require('fs');
const os = require('os');
const path = require('path');

const FILE = process.env.PUBLIC_URL_FILE ||
  path.join(__dirname, '..', '..', '..', 'PUBLIC_URL.txt');

// Dev origins keep `npm run dev` (Vite on :5173 against the API on :8080) working.
const DEV_ORIGINS = ['http://localhost:5173', 'http://127.0.0.1:5173'];

// The app is also served to phones and other machines on the same Wi-Fi/LAN.
// Those clients see this machine by its current IPv4 address, so the browser
// Origin is http://192.168.x.x:5173 (dev) or :8080 (single-port build). The
// address is discovered at boot and on every CORS check; binding to 0.0.0.0
// means a DHCP change does not require a code edit.
function localNetworkAddresses() {
  const addresses = [];
  for (const iface of Object.values(os.networkInterfaces())) {
    for (const entry of iface || []) {
      if (entry.family === 'IPv4' && !entry.internal) addresses.push(entry.address);
    }
  }
  return [...new Set(addresses)];
}

function localNetworkOrigins() {
  const ports = [...new Set([
    String(process.env.PORT || 8080),
    String(process.env.VITE_PORT || 5173)
  ])];
  const origins = [];
  for (const address of localNetworkAddresses()) {
    for (const port of ports) origins.push(`http://${address}:${port}`);
  }
  // Friendly hostname / mDNS names are optional but commonly used on a LAN.
  const hostname = os.hostname();
  if (hostname) {
    for (const port of ports) {
      origins.push(`http://${hostname}:${port}`, `http://${hostname}.local:${port}`);
    }
  }
  return origins;
}

function localNetworkUrls(port = process.env.PORT || 8080) {
  return localNetworkAddresses().map((address) => `http://${address}:${port}`);
}

// A tunnel (ngrok) may front the Vite dev server rather than the API server.
// When it does, the browser is same-origin with Vite and CORS is not needed, but
// allowing the tunnel origin here keeps direct-to-API setups (and preflight
// probes) working too. Comma-separated, scheme optional.
function tunnelOrigins() {
  const raw = process.env.NGROK_HOST || process.env.Ngrok_domain || process.env.NGROK_DOMAIN || '';
  return raw
    .split(',')
    .map(host => host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, ''))
    .filter(Boolean)
    .flatMap(host => [`https://${host}`, `http://${host}`]);
}

function normalize(raw) {
  if (!raw) return '';
  const value = String(raw)
    .split(/\r?\n/)
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
    .join('');
  if (!value) return '';
  const withScheme = /^https?:\/\//i.test(value) ? value : `https://${value}`;
  return withScheme.replace(/\/+$/, '');
}

let cache = { mtimeMs: 0, value: '' };

function fromFile() {
  try {
    const stat = fs.statSync(FILE);
    if (stat.mtimeMs !== cache.mtimeMs) {
      cache = { mtimeMs: stat.mtimeMs, value: normalize(fs.readFileSync(FILE, 'utf8')) };
    }
  } catch {
    cache = { mtimeMs: 0, value: '' };
  }
  return cache.value;
}

function getPublicUrl() {
  return normalize(process.env.PUBLIC_URL) ||
    normalize(process.env.PUBLIC_BASE_URL) ||
    normalize(process.env.FRONTEND_URL) ||
    fromFile();
}

// Explicit browser origins allowed to call the API. A split deployment keeps
// the frontend on Vercel and the API on Render, so the frontend origin is not
// the API's own origin. Accept one or more comma-separated values in
// CORS_ORIGINS (and FRONTEND_URL as the single-origin shorthand).
function configuredOrigins() {
  const raw = [process.env.CORS_ORIGINS, process.env.CORS_ORIGIN, process.env.FRONTEND_URL]
    .filter(Boolean)
    .join(',');
  return raw
    .split(',')
    .map((value) => normalize(value.trim()))
    .filter(Boolean)
    .map((value) => {
      try { return new URL(value).origin; } catch { return value.replace(/\/+$/, ''); }
    });
}

// Mirror the resolved URL into the specific env keys the app already reads, so
// email links and the registration wizard all use it without each caller knowing
// where it came from. Explicit .env values always win.
function applyPublicUrl() {
  const url = getPublicUrl();
  if (!url) return '';
  const setIfEmpty = (key, value) => { if (!process.env[key]) process.env[key] = value; };
  setIfEmpty('APP_URL', url);
  return url;
}

function allowedOrigins() {
  const url = getPublicUrl();
  const origins = [...DEV_ORIGINS, ...localNetworkOrigins(), ...tunnelOrigins(), ...configuredOrigins()];
  if (url) {
    try { origins.push(new URL(url).origin); } catch { origins.push(url.replace(/\/+$/, '')); }
  }
  return [...new Set(origins)];
}

module.exports = {
  getPublicUrl, applyPublicUrl, allowedOrigins, localNetworkAddresses, localNetworkUrls, FILE
};
