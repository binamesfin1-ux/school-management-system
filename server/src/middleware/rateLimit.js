// Minimal in-process fixed-window rate limiter.
//
// The login endpoints are the only thing standing between this app and online
// password guessing, and there was previously no limit at all. Kept dependency
// free on purpose — this is a single-node local app, so an in-memory window is
// sufficient and avoids pulling in a store.

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 12;

const buckets = new Map();

// Drop stale buckets periodically so a long-running server does not accumulate
// one entry per IP forever.
const sweeper = setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, WINDOW_MS);
if (sweeper.unref) sweeper.unref();

function clientKey(req) {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

function rateLimit({ windowMs = WINDOW_MS, max = MAX_ATTEMPTS, message, scope, refundSuccess = true } = {}) {
  return function (req, res, next) {
    // `scope` deliberately drops the path from the key. Without it every route
    // gets its own counter, so an attacker simply multiplies their budget by
    // cycling through the login endpoints.
    const key = scope ? `${scope}|${clientKey(req)}` : `${req.baseUrl || ''}${req.path}|${clientKey(req)}`;
    const now = Date.now();
    let bucket = buckets.get(key);

    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + windowMs };
      buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);

    res.setHeader('X-RateLimit-Limit', max);
    res.setHeader('X-RateLimit-Remaining', remaining);
    res.setHeader('X-RateLimit-Reset', Math.ceil(bucket.resetAt / 1000));

    if (bucket.count > max) {
      const retryAfter = Math.ceil((bucket.resetAt - now) / 1000);
      res.setHeader('Retry-After', retryAfter);
      return res.status(429).json({
        error: message || `Too many attempts. Please try again in ${Math.ceil(retryAfter / 60)} minute(s).`,
        retryAfter
      });
    }

    // Hand a successful request back: only failures count against the budget.
    // Clearing the whole bucket on success (the previous resetLoginLimiter)
    // let an attacker with ONE valid credential reset their IP's counter after
    // every 12 guesses, so guessing was effectively unlimited. Refunding just
    // this attempt carries no such lever -- a guesser only ever generates 4xx,
    // so their failures keep accumulating while a legitimate user who mistyped
    // a few times then succeeds is never left one typo away from a lockout.
    res.on('finish', () => {
      // Action endpoints that actually send an email (OTP start/resend) must
      // keep counting even when they succeed: a 2xx "code sent" is exactly the
      // request an abuser wants to repeat. Callers opt out with refundSuccess:false.
      if (refundSuccess && res.statusCode < 400 && bucket.count > 0) bucket.count -= 1;
    });

    next();
  };
}

// A single shared budget for every credential-checking endpoint, so an attacker
// cannot spread guesses across the different login routes to multiply their
// attempt budget. The reset-password limiter is a separate scope on purpose —
// confirming a token is not guessing a password.
const loginLimiter = rateLimit({
  max: MAX_ATTEMPTS,
  scope: 'auth.login',
  message: 'Too many login attempts. Please wait a few minutes and try again.'
});

const resetLimiter = rateLimit({
  max: 5,
  scope: 'auth.reset',
  message: 'Too many attempts. Please wait a few minutes and try again.'
});

const passwordChangeLimiter = rateLimit({
  max: 8,
  scope: 'auth.password',
  message: 'Too many password attempts. Please wait a few minutes and try again.'
});

// Starting a recovery challenge is cheap and answers do not reveal account
// existence. It still needs its own generous ceiling so one IP cannot fill the
// challenge collection or brute force many accounts' questions at once.
const recoveryLimiter = rateLimit({
  max: 20,
  scope: 'auth.recovery',
  message: 'Too many recovery attempts. Please wait a few minutes and try again.'
});

// Locating an account and emailing a one-time code is a real outbound action,
// so successful requests still count. Five attempts per window is plenty for a
// person who mistyped their name and stops inbox flooding or name probing.
const recoveryEmailLimiter = rateLimit({
  max: 5,
  scope: 'auth.recovery.email',
  refundSuccess: false,
  message: 'Too many recovery codes requested. Please wait a few minutes and try again.'
});

// Resending is separately budgeted from the initial lookup. The per-challenge
// cooldown and resend cap are enforced in the route; this is the IP ceiling.
const recoveryResendLimiter = rateLimit({
  max: 10,
  scope: 'auth.recovery.resend',
  refundSuccess: false,
  message: 'Too many code resend requests. Please wait a few minutes and try again.'
});

// Test-only. The login budget is shared across every credential-checking route
// by design, which means a test file exercising several of them would trip the
// production 429s. Clearing the buckets keeps the tests independent of the
// limits instead of loosening them. Not referenced by any route.
function __resetAllLimiters() {
  buckets.clear();
}

module.exports = rateLimit;
module.exports.loginLimiter = loginLimiter;
module.exports.resetLimiter = resetLimiter;
module.exports.passwordChangeLimiter = passwordChangeLimiter;
module.exports.recoveryLimiter = recoveryLimiter;
module.exports.recoveryEmailLimiter = recoveryEmailLimiter;
module.exports.recoveryResendLimiter = recoveryResendLimiter;
module.exports.__resetAllLimiters = __resetAllLimiters;
