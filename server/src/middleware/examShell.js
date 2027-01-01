// Proof that a request came from the managed exam shell, not an ordinary
// browser. This is the server half of the "shell required" gate.
//
// Honest boundary: the signing key ships with the installer, so a determined
// student who can read the installed config can extract it. This gate stops the
// everyday bypass (open the exam in Chrome/Edge, or share the paper link), not
// a student with local admin rights. Per-device enrolment or mTLS is the next
// step if a school needs cryptographic attestation.
//
// Enable with:
//   EXAM_SHELL_REQUIRED=1
//   EXAM_SHELL_KEY=<same key entered in the shell's setup screen>
//
// The shell signs METHOD\nPATH\nDEVICE\nTIMESTAMP\nNONCE with HMAC-SHA256. A
// timestamp window and a nonce cache stop a captured request from being replayed
// from a normal browser.

const crypto = require('node:crypto');

const DEVICE_HEADER = 'x-exam-shell-device';
const TIMESTAMP_HEADER = 'x-exam-shell-timestamp';
const NONCE_HEADER = 'x-exam-shell-nonce';
const SIGNATURE_HEADER = 'x-exam-shell-signature';

// Five minutes is generous for a slow lab network while keeping a captured
// request short-lived. The nonce cache lasts twice that, so a nonce cannot be
// reused anywhere inside the accepted window.
const MAX_CLOCK_SKEW_MS = 5 * 60 * 1000;
const NONCE_TTL_MS = MAX_CLOCK_SKEW_MS * 2;

const seenNonces = new Map();
let missingKeyLogged = false;

function isExamShellRequired() {
  const value = String(process.env.EXAM_SHELL_REQUIRED || '').trim().toLowerCase();
  return value === '1' || value === 'true' || value === 'yes';
}

function examShellKey() {
  return typeof process.env.EXAM_SHELL_KEY === 'string'
    ? process.env.EXAM_SHELL_KEY.trim()
    : '';
}

function canonicalRequest({ deviceId, timestamp, nonce, method, path }) {
  return [
    String(deviceId || ''),
    String(timestamp || ''),
    String(nonce || ''),
    String(method || 'GET').toUpperCase(),
    String(path || '/')
  ].join('\n');
}

// Exported so a test (or a future enrolment tool) can produce the same value.
function signExamShellRequest({ key, deviceId, timestamp, nonce, method, path }) {
  return crypto
    .createHmac('sha256', String(key || ''))
    .update(canonicalRequest({ deviceId, timestamp, nonce, method, path }))
    .digest('hex');
}

function header(req, name) {
  const value = req.headers ? req.headers[name] : '';
  return Array.isArray(value) ? value[0] : value;
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''), 'utf8');
  const right = Buffer.from(String(b || ''), 'utf8');
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function pruneNonces(now) {
  for (const [nonce, expiresAt] of seenNonces) {
    if (expiresAt <= now) seenNonces.delete(nonce);
  }
}

function reject(res, error, code) {
  return res.status(403).json({ error, code });
}

function requireExamShell(req, res, next) {
  if (!isExamShellRequired()) return next();

  const key = examShellKey();
  if (!key) {
    if (!missingKeyLogged) {
      missingKeyLogged = true;
      console.error('[examShell] EXAM_SHELL_REQUIRED is set but EXAM_SHELL_KEY is missing');
    }
    return res.status(503).json({
      error: 'The exam server is not configured for the exam app. Ask IT.',
      code: 'exam_shell_misconfigured'
    });
  }

  const deviceId = String(header(req, DEVICE_HEADER) || '').trim();
  const timestamp = String(header(req, TIMESTAMP_HEADER) || '').trim();
  const nonce = String(header(req, NONCE_HEADER) || '').trim();
  const signature = String(header(req, SIGNATURE_HEADER) || '').trim();

  if (!deviceId || !timestamp || !nonce || !signature) {
    return reject(
      res,
      'This exam can only be taken in the Exam Center app. Open it and sign in there.',
      'exam_shell_required'
    );
  }
  if (!/^[A-Za-z0-9._:-]{4,80}$/.test(deviceId) || !/^[a-f0-9]{16,64}$/.test(nonce)) {
    return reject(res, 'The exam app request is not valid. Reopen Exam Center.', 'exam_shell_invalid');
  }

  const at = Number(timestamp);
  const now = Date.now();
  if (!Number.isFinite(at) || Math.abs(now - at) > MAX_CLOCK_SKEW_MS) {
    return reject(res, 'The exam app clock is out of step with the server. Ask IT to fix the time.', 'exam_shell_clock');
  }

  pruneNonces(now);
  if (seenNonces.has(nonce)) {
    return reject(res, 'This exam app request was already used. Reopen Exam Center.', 'exam_shell_replay');
  }

  const path = String(req.originalUrl || req.url || '/').split('?')[0];
  const expected = signExamShellRequest({
    key,
    deviceId,
    timestamp,
    nonce,
    method: req.method,
    path
  });
  if (!safeEqual(signature, expected)) {
    return reject(res, 'The exam app could not prove it is genuine. Reinstall it from IT.', 'exam_shell_invalid');
  }

  seenNonces.set(nonce, now + NONCE_TTL_MS);
  return next();
}

module.exports = {
  DEVICE_HEADER,
  TIMESTAMP_HEADER,
  NONCE_HEADER,
  SIGNATURE_HEADER,
  MAX_CLOCK_SKEW_MS,
  isExamShellRequired,
  canonicalRequest,
  signExamShellRequest,
  requireExamShell
};
