// Auth cookie flags shared by login, session refresh/logout and the exam
// gateway. Production defaults to Secure; a plain-HTTP LAN deployment must
// explicitly set COOKIE_SECURE=false (and ideally move behind HTTPS).

function parseBool(raw) {
  const value = String(raw == null ? '' : raw).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(value)) return true;
  if (['0', 'false', 'no', 'off'].includes(value)) return false;
  return null;
}

function resolveCookieSecure(env = process.env) {
  const explicit = parseBool(env.COOKIE_SECURE);
  if (explicit !== null) return explicit;
  return env.NODE_ENV === 'production';
}

function authCookieOptions(env = process.env) {
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure: resolveCookieSecure(env),
    path: '/'
  };
}

module.exports = { resolveCookieSecure, authCookieOptions };
