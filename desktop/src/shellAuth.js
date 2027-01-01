// Request signing for the server-side "shell required" gate.
//
// The same HMAC is verified by server/src/middleware/examShell.js. This does
// not turn the app into a secure enclave: the key is stored on the lab PC and a
// local admin can read it. It stops the ordinary bypass (opening the paper in a
// normal browser or sharing the link) and makes an off-device copy fail closed.

const crypto = require('node:crypto');

const DEVICE_HEADER = 'x-exam-shell-device';
const TIMESTAMP_HEADER = 'x-exam-shell-timestamp';
const NONCE_HEADER = 'x-exam-shell-nonce';
const SIGNATURE_HEADER = 'x-exam-shell-signature';

const MIN_KEY_LENGTH = 8;
const MAX_KEY_LENGTH = 200;
const MAX_DEVICE_LENGTH = 80;

// A blank key means "do not sign", so schools that have not enabled the gate
// keep working. Anything else shorter than 8 characters is rejected rather than
// silently weakened.
function normalizeExamKey(value) {
  if (typeof value !== 'string') return '';
  const key = value.trim();
  if (!key) return '';
  return key.slice(0, MAX_KEY_LENGTH);
}

function isValidExamKey(value) {
  const key = normalizeExamKey(value);
  return !key || key.length >= MIN_KEY_LENGTH;
}

function normalizeDeviceId(value) {
  const id = typeof value === 'string' ? value.trim().slice(0, MAX_DEVICE_LENGTH) : '';
  return /^[A-Za-z0-9._:-]{4,80}$/.test(id) ? id : '';
}

function newDeviceId() {
  return crypto.randomUUID();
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

function signExamShellRequest({ key, deviceId, timestamp, nonce, method, path }) {
  return crypto
    .createHmac('sha256', String(key || ''))
    .update(canonicalRequest({ deviceId, timestamp, nonce, method, path }))
    .digest('hex');
}

// Headers for one request. `now` and `nonce` are injectable so the unit test can
// assert a stable signature.
function buildSignedHeaders({
  key,
  deviceId,
  method,
  path,
  now = Date.now(),
  nonce = crypto.randomBytes(16).toString('hex')
} = {}) {
  const cleanKey = normalizeExamKey(key);
  const cleanDevice = normalizeDeviceId(deviceId);
  if (!cleanKey || !cleanDevice) return {};
  const timestamp = String(Math.floor(Number(now) || Date.now()));
  const cleanNonce = String(nonce || '').toLowerCase();
  return {
    [DEVICE_HEADER]: cleanDevice,
    [TIMESTAMP_HEADER]: timestamp,
    [NONCE_HEADER]: cleanNonce,
    [SIGNATURE_HEADER]: signExamShellRequest({
      key: cleanKey,
      deviceId: cleanDevice,
      timestamp,
      nonce: cleanNonce,
      method,
      path
    })
  };
}

module.exports = {
  DEVICE_HEADER,
  TIMESTAMP_HEADER,
  NONCE_HEADER,
  SIGNATURE_HEADER,
  MIN_KEY_LENGTH,
  normalizeExamKey,
  isValidExamKey,
  normalizeDeviceId,
  newDeviceId,
  canonicalRequest,
  signExamShellRequest,
  buildSignedHeaders
};
