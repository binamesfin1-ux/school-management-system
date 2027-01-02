const test = require('node:test');
const assert = require('node:assert/strict');
const {
  DEV_FALLBACK_SECRET,
  DEV_CARD_SIGNING_SECRET,
  resolveJwtSecret,
  resolveOtpSecret,
  resolveAiEncryptionSecret,
  resolveCardSigningSecret
} = require('../src/config/secrets');
const {
  resolveCookieSecure,
  resolveCookieSameSite,
  isCrossOriginRequest,
  authCookieOptions
} = require('../src/config/cookies');
const { allowedOrigins } = require('../src/config/publicUrl');

const STRONG = 'a'.repeat(64);

test('development falls back to the documented local secrets', () => {
  assert.equal(resolveJwtSecret({ NODE_ENV: 'development' }), DEV_FALLBACK_SECRET);
  assert.equal(resolveOtpSecret({ NODE_ENV: 'development' }), DEV_FALLBACK_SECRET);
  assert.equal(resolveAiEncryptionSecret({ NODE_ENV: 'development' }), DEV_FALLBACK_SECRET);
  assert.equal(resolveCardSigningSecret({ NODE_ENV: 'development' }), DEV_CARD_SIGNING_SECRET);
});

test('production refuses the public JWT fallback and short secrets', () => {
  assert.throws(
    () => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: DEV_FALLBACK_SECRET }),
    /development fallback/
  );
  assert.throws(() => resolveJwtSecret({ NODE_ENV: 'production' }), /JWT_SECRET must be set/);
  assert.throws(
    () => resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: 'short-secret' }),
    /at least 32/
  );
  assert.equal(resolveJwtSecret({ NODE_ENV: 'production', JWT_SECRET: STRONG }), STRONG);
});

test('production requires private card signing and rejects the dev card secret', () => {
  assert.throws(
    () => resolveCardSigningSecret({ NODE_ENV: 'production' }),
    /CARD_SIGNING_SECRET must be set/
  );
  assert.throws(
    () => resolveCardSigningSecret({ NODE_ENV: 'production', CARD_SIGNING_SECRET: DEV_CARD_SIGNING_SECRET }),
    /CARD_SIGNING_SECRET must be a private value/
  );
  assert.equal(
    resolveCardSigningSecret({ NODE_ENV: 'production', CARD_SIGNING_SECRET: STRONG }),
    STRONG
  );
});

test('production OTP and AI-key secrets fall back to the validated JWT secret', () => {
  const prod = { NODE_ENV: 'production', JWT_SECRET: STRONG };
  assert.equal(resolveOtpSecret(prod), STRONG);
  assert.equal(resolveAiEncryptionSecret(prod), STRONG);
  assert.equal(
    resolveAiEncryptionSecret({ ...prod, AI_KEY_ENCRYPTION_SECRET: 'b'.repeat(48) }),
    'b'.repeat(48)
  );
  assert.throws(
    () => resolveOtpSecret({ ...prod, OTP_SECRET: DEV_FALLBACK_SECRET }),
    /OTP_SECRET must be a private value/
  );
  assert.throws(
    () => resolveAiEncryptionSecret({ ...prod, AI_KEY_ENCRYPTION_SECRET: 'short' }),
    /AI_KEY_ENCRYPTION_SECRET must be a private value/
  );
});

test('auth cookies default to Secure in production and can be overridden explicitly', () => {
  assert.equal(resolveCookieSecure({ NODE_ENV: 'production' }), true);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'development' }), false);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }), false);
  assert.equal(resolveCookieSecure({ NODE_ENV: 'development', COOKIE_SECURE: 'true' }), true);
  assert.deepEqual(authCookieOptions({ NODE_ENV: 'production' }), {
    httpOnly: true,
    sameSite: 'lax',
    secure: true,
    path: '/'
  });
  assert.equal(
    authCookieOptions({ NODE_ENV: 'production', COOKIE_SECURE: 'false' }).secure,
    false
  );
});

test('cross-origin auth requests get SameSite=None Secure cookies so split deployments keep sessions', () => {
  const crossReq = {
    headers: {
      origin: 'https://school.example.vercel.app',
      host: 'school-api.onrender.com',
      'x-forwarded-proto': 'https'
    }
  };
  assert.equal(isCrossOriginRequest(crossReq), true);
  assert.equal(resolveCookieSameSite({ NODE_ENV: 'production' }, crossReq), 'none');
  assert.deepEqual(authCookieOptions({ NODE_ENV: 'production' }, crossReq), {
    httpOnly: true,
    sameSite: 'none',
    secure: true,
    path: '/'
  });

  const sameOriginReq = {
    headers: {
      origin: 'https://school.example.com',
      host: 'school.example.com',
      'x-forwarded-proto': 'https'
    }
  };
  assert.equal(isCrossOriginRequest(sameOriginReq), false);
  assert.equal(resolveCookieSameSite({ NODE_ENV: 'production' }, sameOriginReq), 'lax');
  assert.equal(resolveCookieSameSite({ NODE_ENV: 'production', COOKIE_SAME_SITE: 'strict' }, crossReq), 'strict');

  // Vite's dev proxy changes the port, not the site; keep Lax there.
  const devProxyReq = {
    headers: { origin: 'http://localhost:5173', host: 'localhost:8080' }
  };
  assert.equal(isCrossOriginRequest(devProxyReq), false);
  assert.equal(resolveCookieSameSite({ NODE_ENV: 'development' }, devProxyReq), 'lax');
});

test('allowedOrigins includes explicit split-deployment frontend origins', () => {
  const saved = {
    CORS_ORIGINS: process.env.CORS_ORIGINS,
    FRONTEND_URL: process.env.FRONTEND_URL,
    PUBLIC_URL: process.env.PUBLIC_URL
  };
  try {
    process.env.PUBLIC_URL = '';
    process.env.FRONTEND_URL = 'https://frontend.example.vercel.app/';
    process.env.CORS_ORIGINS = 'https://preview.example.vercel.app, https://other.example.com/';
    const origins = allowedOrigins();
    assert.ok(origins.includes('https://frontend.example.vercel.app'));
    assert.ok(origins.includes('https://preview.example.vercel.app'));
    assert.ok(origins.includes('https://other.example.com'));
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
