// Navigation policy for the exam shell.
//
// Deliberately Electron-free so the rules can be unit tested now and reused by
// the future Android (Capacitor) shell. This module only answers "is this URL
// the school's server?" and "where does the app start?". The active-exam route
// lock lives in the web app (client/src/utils/examShell.js) because React
// Router changes the URL without a document navigation, which the native layer
// never sees.

const START_PATH = '/login';
const EXAM_SESSION_PATH = '/student/exam-session';
const PROBE_PATH = '/api/health';
const SHELL_NAME = 'Exam Center';

// Built-in hosted deployment. The browser client is on Vercel while the API
// (auth, exams, uploads, proctoring) is on Render. A self-hosted school server
// serves both from one origin and overrides this through the setup screen or
// protected configuration.
const DEFAULT_SERVER_URL = 'https://school-management-system-beta-umber.vercel.app';
const DEFAULT_API_URL = 'https://srms-kwm7.onrender.com';

// A server address is an origin. Paths, queries, hashes and embedded
// credentials are stripped so the shell can append its own routes and never
// stores a password in the config file.
function normalizeServerUrl(raw) {
  if (typeof raw !== 'string') return '';
  const value = raw.trim();
  if (!value) return '';
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    if (!url.hostname) return '';
    if (url.username || url.password) return '';
    return url.origin;
  } catch {
    return '';
  }
}

// Origin of any absolute http(s) URL, or '' when it is not one. Used to decide
// whether a navigation stays inside the school's own app.
function originOf(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
    return url.origin;
  } catch {
    return '';
  }
}

function isSameOrigin(candidate, base) {
  const a = originOf(candidate);
  const b = originOf(base);
  return !!a && a === b;
}

// Where the API lives for a given client origin. Only the built-in split
// deployment separates the two; every other address is assumed to host both.
function apiOriginFor(serverUrl) {
  const origin = normalizeServerUrl(serverUrl);
  if (!origin) return '';
  return origin === DEFAULT_SERVER_URL ? DEFAULT_API_URL : origin;
}

function buildStartUrl(serverUrl) {
  const origin = normalizeServerUrl(serverUrl);
  return origin ? `${origin}${START_PATH}` : '';
}

// Where a restored power-failure sitting opens. The exam id comes from the
// encrypted active-sitting marker, never from a URL the page can edit, and it is
// limited to the characters Mongo ids use so it cannot smuggle a path.
function buildExamResumeUrl(serverUrl, examId) {
  const origin = normalizeServerUrl(serverUrl);
  const id = typeof examId === 'string' ? examId.trim() : '';
  if (!origin || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return '';
  return `${origin}${EXAM_SESSION_PATH}/${encodeURIComponent(id)}`;
}

function buildProbeUrl(serverUrl) {
  const origin = apiOriginFor(serverUrl);
  return origin ? `${origin}${PROBE_PATH}` : '';
}

module.exports = {
  START_PATH,
  EXAM_SESSION_PATH,
  PROBE_PATH,
  SHELL_NAME,
  DEFAULT_SERVER_URL,
  DEFAULT_API_URL,
  normalizeServerUrl,
  originOf,
  isSameOrigin,
  apiOriginFor,
  buildStartUrl,
  buildExamResumeUrl,
  buildProbeUrl
};
