// Central production-secret validation.
//
// The development fallbacks are public in this repository. In production a
// deployment must provide its own random values; failing closed at boot/use is
// better than silently signing sessions, ID cards or encrypted AI keys with a
// key anyone can read from the source tree.

const DEV_FALLBACK_SECRET = 'eduos_local_dev_secret_key_2026_change_in_production';
const DEV_CARD_SIGNING_SECRET = 'eduos-local-id-card-signer';
const MIN_SECRET_LENGTH = 32;

function isProduction(env) {
  return (env || process.env).NODE_ENV === 'production';
}

function value(env, key) {
  const raw = env[key];
  return typeof raw === 'string' ? raw.trim() : '';
}

function tooWeak(secret) {
  return secret.length < MIN_SECRET_LENGTH ||
    secret === DEV_FALLBACK_SECRET ||
    secret === DEV_CARD_SIGNING_SECRET;
}

function resolveJwtSecret(env = process.env) {
  const configured = value(env, 'JWT_SECRET');
  if (isProduction(env)) {
    if (!configured) {
      throw new Error('JWT_SECRET must be set (server/.env) when NODE_ENV=production.');
    }
    if (configured === DEV_FALLBACK_SECRET) {
      throw new Error('JWT_SECRET must not use the public development fallback in production.');
    }
    if (configured.length < MIN_SECRET_LENGTH) {
      throw new Error(`JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production.`);
    }
    return configured;
  }
  return configured || DEV_FALLBACK_SECRET;
}

function resolveOtpSecret(env = process.env) {
  const configured = value(env, 'OTP_SECRET');
  if (isProduction(env)) {
    if (configured) {
      if (tooWeak(configured)) {
        throw new Error(`OTP_SECRET must be a private value of at least ${MIN_SECRET_LENGTH} characters in production.`);
      }
      return configured;
    }
    return resolveJwtSecret(env);
  }
  return configured || value(env, 'JWT_SECRET') || DEV_FALLBACK_SECRET;
}

function resolveAiEncryptionSecret(env = process.env) {
  const configured = value(env, 'AI_KEY_ENCRYPTION_SECRET');
  if (isProduction(env)) {
    if (configured) {
      if (tooWeak(configured)) {
        throw new Error(`AI_KEY_ENCRYPTION_SECRET must be a private value of at least ${MIN_SECRET_LENGTH} characters in production.`);
      }
      return configured;
    }
    return resolveJwtSecret(env);
  }
  return configured || value(env, 'JWT_SECRET') || DEV_FALLBACK_SECRET;
}

function resolveCardSigningSecret(env = process.env) {
  const configured = value(env, 'CARD_SIGNING_SECRET');
  if (isProduction(env)) {
    if (!configured) {
      throw new Error('CARD_SIGNING_SECRET must be set (server/.env) when NODE_ENV=production.');
    }
    if (tooWeak(configured)) {
      throw new Error(`CARD_SIGNING_SECRET must be a private value of at least ${MIN_SECRET_LENGTH} characters in production.`);
    }
    return configured;
  }
  return configured || DEV_CARD_SIGNING_SECRET;
}

module.exports = {
  DEV_FALLBACK_SECRET,
  DEV_CARD_SIGNING_SECRET,
  MIN_SECRET_LENGTH,
  resolveJwtSecret,
  resolveOtpSecret,
  resolveAiEncryptionSecret,
  resolveCardSigningSecret
};
