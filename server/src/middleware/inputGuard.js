// Global request-shape guard.
//
// Mongoose treats a plain object such as { $gt: '' } as a query operator, which
// is this stack's equivalent of SQL injection: a login body of
// { username: { $ne: null }, password: { $ne: null } } could otherwise match the
// first account in the collection. Prototype-pollution keys (__proto__,
// constructor, prototype) are the other classic JSON attack.
//
// Legitimate clients never send "$"-prefixed or prototype keys, so an API
// request that contains one is rejected with a controlled 400 before any route
// sees it. Dotted keys are stripped instead of rejected: they cannot act as an
// operator on their own, and deleting them keeps an older client from crashing.
// This runs once for the whole app, so every route (including future ones) is
// covered without having to remember a per-route validation call.

const DANGEROUS_KEYS = new Set(['__proto__', 'prototype', 'constructor']);
const MAX_DEPTH = 30;
// Uploaded images are accepted as data URLs and can be several megabytes. Any
// other single string larger than this is abuse, not content.
const MAX_STRING_LENGTH = 2 * 1024 * 1024;

class UnsafePayloadError extends Error {}

function walk(value, depth) {
  if (depth > MAX_DEPTH) throw new UnsafePayloadError('Payload is nested too deeply.');
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    if (value.length > MAX_STRING_LENGTH && !value.startsWith('data:')) {
      throw new UnsafePayloadError('Payload contains an oversized value.');
    }
    return value;
  }
  if (typeof value !== 'object') return value;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      value[i] = walk(value[i], depth + 1);
    }
    return value;
  }

  for (const key of Object.keys(value)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new UnsafePayloadError('Payload contains a forbidden key.');
    }
    if (key.startsWith('$')) {
      // Mongo query/update operators are built by the server, never by a client.
      throw new UnsafePayloadError('Payload contains a forbidden key.');
    }
    if (key.includes('\u0000') || key.includes('.')) {
      delete value[key];
      continue;
    }
    value[key] = walk(value[key], depth + 1);
  }
  return value;
}

function inputGuard(req, res, next) {
  try {
    if (req.body && typeof req.body === 'object') {
      req.body = walk(req.body, 0);
    }

    // Express 5 exposes req.query through a prototype getter, so assigning to
    // it silently does nothing. Define an own property to keep the sanitised
    // object for every later access in this request.
    const query = req.query;
    if (query && typeof query === 'object') {
      Object.defineProperty(req, 'query', {
        value: walk(query, 0),
        writable: true,
        configurable: true,
        enumerable: true
      });
    }

    next();
  } catch (err) {
    if (err instanceof UnsafePayloadError) {
      return res.status(400).json({ error: 'Invalid request payload.' });
    }
    next(err);
  }
}

module.exports = { inputGuard, UnsafePayloadError };
