import axios from 'axios';
import { beginAppLoading, endAppLoading } from './utils/appLoading';

// Where the API gateway lives — configure it once in an env file, never in code.
//
//   client/.env            VITE_API_URL=                        (same-origin: the
//                          Vite dev server proxies /api, /uploads and /ws to the
//                          backend, so localhost and any tunnel URL both work)
//   client/.env.production VITE_API_URL=                        (same-origin:
//                          the built app and the API are served by the same
//                          server, e.g. behind an ngrok or Cloudflare tunnel)
//
// An empty value means same-origin: requests go to /api on the page's own host.
// Set it to an absolute origin (http://host:port) only when the API genuinely
// lives somewhere else.
const API_ORIGIN = (import.meta.env.VITE_API_URL || '').replace(/\/+$/, '');
const API_BASE = `${API_ORIGIN}/api`;

const api = axios.create({
  baseURL: API_BASE,
  withCredentials: true,
  headers: { 'Content-Type': 'application/json' }
});

// Which specialist workspace the browser is standing in, if any.
//
// The director may open the academics and registrar workspaces read-only, and
// each of those roles chooses which pages they can see (oversight). The layouts
// hide the nav item, but hiding is not enforcement — tagging the request lets the
// server refuse the underlying API too. Everything outside /academics and
// /registrar (including the director's own /admin tree) is untagged and
// unaffected.
function workspaceScope() {
  const seg = typeof window !== 'undefined' ? (window.location.pathname.split('/')[1] || '') : '';
  return seg === 'academics' || seg === 'registrar' ? seg : '';
}

function storedToken() {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem('token') || '';
  } catch {
    return '';
  }
}

// Raw fetch() callers (the streaming BnexusAI chat and student AI tutor) bypass
// the axios interceptor, so they need the same bearer token explicitly. Without
// it the cross-origin request has no cookie and the API answers 401.
export function authHeaders(extra = {}) {
  const headers = { ...extra };
  const token = storedToken();
  const hasAuth = Object.keys(headers).some((key) => key.toLowerCase() === 'authorization');
  if (token && !hasAuth) headers.Authorization = `Bearer ${token}`;
  return headers;
}

// Cross-origin deployments (for example a Vercel frontend calling a Render API)
// do not receive the SameSite=Lax auth cookie on XHR/fetch, so a page refresh
// cannot restore the session from the cookie alone. Mirror the JWT saved at
// login into Authorization; the API reads the cookie first and falls back to
// this bearer token, keeping reloads signed in on both same-origin and split
// deployments.
api.interceptors.request.use((config) => {
  const token = storedToken();
  if (token) {
    config.headers = config.headers || {};
    const hasAuth = typeof config.headers.get === 'function'
      ? Boolean(config.headers.get('Authorization'))
      : Boolean(config.headers.Authorization);
    if (!hasAuth) {
      if (typeof config.headers.set === 'function') {
        config.headers.set('Authorization', `Bearer ${token}`);
      } else {
        config.headers.Authorization = `Bearer ${token}`;
      }
    }
  }

  const scope = workspaceScope();
  if (scope) config.headers['X-Workspace'] = scope;
  else if (config.headers) delete config.headers['X-Workspace'];

  // Foreground requests feed the corner loading indicator. Background timers
  // pass `{ silent: true }` so they never make it flash.
  if (config.silent !== true) {
    config.__appLoading = true;
    beginAppLoading();
  }
  return config;
});

function finishLoading(config) {
  if (!config || config.__appLoading !== true) return;
  config.__appLoading = false;
  endAppLoading();
}

api.interceptors.response.use(
  (res) => {
    finishLoading(res.config);
    return res;
  },
  (err) => {
    finishLoading(err?.config);
    if (err.response && err.response.status === 401) {
      // optionally redirect later
    }
    // A suspended student (suspended after logging in) gets a 403 with
    // `suspended: true` from the backend on any student API call. Route them
    // to the suspended screen instead of leaving them on the dashboard.
    if (err.response && err.response.status === 403 && err.response.data && err.response.data.suspended) {
      if (window.location.pathname !== '/student/suspended') {
        window.location.href = '/student/suspended';
      }
    }
    return Promise.reject(err);
  }
);

// WebSocket gateway follows the same rule: an explicit API origin means that
// server's ws:// address; a same-origin setup uses the page's own host (wss over
// https) on the /ws path, which the Vite dev proxy (and the single-port
// production server) forwards to the realtime hub. Each caller appends
// `?token=...&portal=...`.
export const WS_URL = (() => {
  if (API_ORIGIN) return API_ORIGIN.replace(/^http/, 'ws');
  if (typeof window === 'undefined') return 'ws://localhost:8080/ws';
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws`;
})();

// Uploaded files are stored as root-relative paths ("/uploads/...") and are
// served by the API server, not the Vite dev server. Resolving such a path
// against the page origin therefore hits Vite's SPA fallback and lands the
// student back on the homepage. Anchor it to the API origin instead, derived
// from baseURL so the two can never drift apart.
export function assetUrl(filePath) {
  if (!filePath) return '';
  if (/^(https?:)?\/\//i.test(filePath) || filePath.startsWith('data:')) return filePath;
  const origin = API_BASE.replace(/\/api\/?$/, '');
  return origin + (filePath.startsWith('/') ? filePath : `/${filePath}`);
}

// A server resource (for example /api/exams/proctor/evidence/...) for a
// request made through this axios instance. The instance already adds its
// /api baseURL to relative paths, so passing the public /api/... URL raw would
// request /api/api/... instead.
export function apiRequestUrl(filePath) {
  const resolved = assetUrl(filePath);
  if (resolved.startsWith(`${API_BASE}/`)) return resolved.slice(API_BASE.length);
  return resolved;
}

export function fetchMe() {
  return api.get('/auth/me');
}

export default api;
