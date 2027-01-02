// Auth cookie flags shared by login, session refresh/logout, account updates
// and the exam gateway. Production defaults to Secure; a plain-HTTP LAN
// deployment must explicitly set COOKIE_SECURE=false (and ideally move behind
// HTTPS).
//
// Split deployments (a Vercel frontend calling a Render API) are cross-site
// from the browser's point of view: a SameSite=Lax cookie is rejected there.
// When the incoming request carries an Origin from another site, the cookie is
// issued with SameSite=None + Secure instead, which is the only combination
// browsers accept in a cross-site context. Same-origin deployments keep Lax.
// COOKIE_SAME_SITE can force lax/strict/none for unusual setups.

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

function firstHeader(value) {
  return String(value || '').split(',')[0].trim();
}

// SameSite is about sites (scheme + host), not ports. Two ports on localhost
// are same-site, which is why the Vite dev proxy must keep a Lax cookie.
function siteKey(url) {
  const host = url.hostname.toLowerCase();
  const labels = host.split('.');
  const secondLevel = labels.length >= 2 ? labels[labels.length - 2] : '';
  const last = labels[labels.length - 1] || '';
  const twoPartSuffix = ['co', 'com', 'org', 'net', 'gov', 'edu', 'ac']
    .includes(secondLevel) && /^[a-z]{2}$/.test(last);
  const site = labels.length >= 2
    ? (twoPartSuffix && labels.length >= 3 ? labels.slice(-3) : labels.slice(-2)).join('.')
    : host;
  return `${url.protocol}//${site}`;
}

function isCrossOriginRequest(req) {
  const origin = req && req.headers && req.headers.origin;
  if (!origin) return false;
  try {
    const originUrl = new URL(origin);
    const host = firstHeader(
      (req.headers && (req.headers['x-forwarded-host'] || req.headers.host)) || ''
    );
    const proto = firstHeader(
      (req.headers && req.headers['x-forwarded-proto']) || (req && req.protocol) || ''
    ).replace(/:$/, '');
    if (!host) return false;
    const requestUrl = new URL(`${proto || 'http'}://${host}`);
    return siteKey(originUrl) !== siteKey(requestUrl);
  } catch {
    return false;
  }
}

function resolveCookieSameSite(env = process.env, req = null) {
  const explicit = String(env.COOKIE_SAME_SITE || '').trim().toLowerCase();
  if (['lax', 'strict', 'none'].includes(explicit)) return explicit;
  return isCrossOriginRequest(req) ? 'none' : 'lax';
}

function authCookieOptions(env = process.env, req = null) {
  const sameSite = resolveCookieSameSite(env, req);
  // Browsers reject SameSite=None unless the cookie is also Secure.
  const secure = sameSite === 'none' ? true : resolveCookieSecure(env);
  return {
    httpOnly: true,
    sameSite,
    secure,
    path: '/'
  };
}

module.exports = {
  resolveCookieSecure,
  resolveCookieSameSite,
  isCrossOriginRequest,
  authCookieOptions
};
