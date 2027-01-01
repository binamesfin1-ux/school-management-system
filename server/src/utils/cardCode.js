// Signed, non-guessable student ID card tokens.
//
// A printed card QR only ever encodes the token this module produces. The token
// is `v1.<schoolId>.<studentId>.<seq>.<sig>` where every part is base64url and
//
//   sig = first 8 bytes of HMAC-SHA256(key, "<schoolId>.<studentId>.<seq>")
//
// and the key is derived per school. Properties, deliberately:
//
//  1. Carries no personal data. schoolId/studentId/seq are opaque ids and a
//     timestamp; the person's name is never inside the code.
//  2. Non-guessable. seq mixes the issue millisecond with one random byte, and
//     even with that known, forging a code for another student requires the key.
//  3. Signed. The HMAC lets a scanner confirm the code was really issued here
//     and has not been altered -- a photocopied or typed code with one digit
//     changed fails verification instead of resolving to a different student.
//  4. School-scoped. Two schools can never verify each other's codes.

const crypto = require('crypto');
const { resolveCardSigningSecret } = require('../config/secrets');

const TOKEN_VERSION = 'v1';
// Truncating an HMAC to 8 bytes keeps codes short to type while still giving an
// attacker no forgery path (they would need ~2^64 guesses on a live key).
const SIG_BYTES = 8;
const SEP = '.';

// A site-wide secret. The school id is mixed in regardless, so sharing a secret
// never risks two schools cross-verifying each other's codes. Outside
// production a fixed local value keeps dev/test working; in production a
// private value is mandatory, because a known default would let anyone forge a
// card for any student.
const CARD_SIGNING_SECRET = resolveCardSigningSecret();

function keyFor(schoolId) {
  return Buffer.from(`${CARD_SIGNING_SECRET}::${String(schoolId)}`, 'utf8');
}

function b64(v) {
  return Buffer.from(String(v), 'utf8').toString('base64url');
}

function un64(v) {
  return Buffer.from(String(v), 'base64url').toString('utf8');
}

function sign(payload, schoolId) {
  return crypto
    .createHmac('sha256', keyFor(schoolId))
    .update(payload)
    .digest()
    .subarray(0, SIG_BYTES)
    .toString('base64url');
}

/**
 * Mints a card token for one student.
 *
 * @param {string} schoolId
 * @param {string} studentId
 * @param {Date|number} issuedAt issue timestamp; becomes the unique seq half
 * @returns {string} signed token
 */
function makeCardCode(schoolId, studentId, issuedAt) {
  const t = issuedAt instanceof Date ? issuedAt.getTime() : Number(issuedAt);
  // Two cards for the same school issued within the same millisecond would
  // collide on seq, so fold one random byte in.
  const seq = `${t}-${crypto.randomBytes(1).toString('hex')}`;
  const payload = [b64(schoolId), b64(studentId), b64(seq)].join(SEP);
  return [TOKEN_VERSION, payload, sign(payload, schoolId)].join(SEP);
}

/**
 * Verifies a token and returns the student/school ids it was minted for.
 *
 * @param {string} code the raw scanned/typed token
 * @param {string} schoolId the school whose key must have signed it
 * @returns {{ok: boolean, schoolId?: string, studentId?: string, seq?: string}}
 */
function verifyCardCode(code, schoolId) {
  if (typeof code !== 'string') return { ok: false };
  const dot = code.split(SEP);
  if (dot.length < 2 || dot[0] !== TOKEN_VERSION) return { ok: false };
  // The payload itself is dot-joined, so it spans every field but the last,
  // which is the signature.
  const parts = dot.slice(1, dot.length - 1);
  if (parts.length !== 3) return { ok: false };
  const payload = parts.join(SEP);
  const expected = sign(payload, schoolId);
  const given = dot[dot.length - 1] || '';
  // Compare the encoded signature itself, not its decoded bytes. An 8-byte
  // signature is 11 base64url characters, so the last character only carries
  // four significant bits -- decoding first would accept a code whose final
  // character was swapped for any of its three siblings.
  const a = Buffer.from(given, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false };
  return { ok: true, schoolId: un64(parts[0]), studentId: un64(parts[1]), seq: un64(parts[2]) };
}

module.exports = { makeCardCode, verifyCardCode };