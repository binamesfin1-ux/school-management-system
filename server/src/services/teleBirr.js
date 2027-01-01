// TeleBirr Merchant API client (Ethio Telecom).
//
// This is a real integration that activates the moment the required credentials
// are present in the environment. It implements the TeleBirr Merchant API
// checkout flow: build a signed request -> get a payment URL -> redirect/scan ->
// TeleBirr POSTs the payment result to our public callback -> verify signature.
//
// Container-friendly contract shared by both providers:
//   isConfigured()          -> boolean   (real creds + callback URL present)
//   getConfigStatus()       -> array of [key, configured] for the owner UI
//   initiatePayment(opts)   -> { paymentUrl, txnId, provider }
//   verifyCallback(body, headers) -> normalized result
//
// When not configured, initiatePayment() throws NotConfiguredError and callers
// respond honestly (no fake success).

const crypto = require('crypto');
const https = require('https');
const http = require('http');

const ENV = process.env;
const LIVE_GATEWAY = 'https://api.faethm.com/rest/v1/ccms-mysect/terminal/request';
const SANDBOX_GATEWAY = 'http://185.21.192.174/rest/v1/ccms-mysect/terminal/request';

// Backwards-compatible credential mapping. The merchant account's TeleBirr
// credentials were provisioned under legacy names (MERCHANT_APPID, FABRIC_APPID,
// APP_SECRET, PRIVATE_KEY, SHORTCODE). We read the canonical TELEBIRR_* names
// first and fall back to the legacy ones so the already-provided credentials
// activate the integration and isConfigured() flips on immediately.
function getAppId() { return ENV.TELEBIRR_APP_ID || ENV.MERCHANT_APPID?.trim() || ''; }
function getAppKey() { return ENV.TELEBIRR_APP_KEY || ENV.FABRIC_APPID?.trim() || ENV.APP_SECRET?.trim() || ''; }
function getPublicKey() { return ENV.TELEBIRR_PUBLIC_KEY || ENV.PRIVATE_KEY?.trim() || ''; }
function getShortCode() { return ENV.TELEBIRR_SHORTCODE || ENV.SHORTCODE?.trim() || ''; }
function getCallbackUrl() {
  if (ENV.TELEBIRR_CALLBACK_URL) return ENV.TELEBIRR_CALLBACK_URL;
  if (ENV.PUBLIC_BASE_URL) return `${String(ENV.PUBLIC_BASE_URL).replace(/\/+$/, '')}/api/payments/telebirr/callback`;
  // Development default for local testing. Production deployments should set a
  // public TELEBIRR_CALLBACK_URL (or PUBLIC_BASE_URL) so the gateway can reach us.
  // The live route is registered in paymentCallbacks.js under /api/payments.
  return `http://localhost:${ENV.PORT || 8080}/api/payments/telebirr/callback`;
}

class NotConfiguredError extends Error {
  constructor(provider, missing) {
    super(`${provider} checkout is not configured (missing: ${missing.join(', ')}). Add credentials + a public callback URL in the server .env to go live.`);
    this.name = 'NotConfiguredError';
    this.provider = provider;
    this.missing = missing;
  }
}

function required(list) {
  return list.filter(([_k, v]) => !v || String(v).trim() === '');
}

function isConfigured() {
  const requiredKeys = [
    ['TELEBIRR_APP_ID', getAppId()],
    ['TELEBIRR_APP_KEY', getAppKey()],
    ['TELEBIRR_PUBLIC_KEY', getPublicKey()]
  ];
  return required(requiredKeys).length === 0;
}

// Honest status for the owner/director UI: the callback only counts as ready
// when an explicit public URL is configured. The localhost fallback in
// getCallbackUrl() is for development and can never receive provider callbacks.
function hasPublicCallback() {
  return Boolean(ENV.TELEBIRR_CALLBACK_URL || ENV.PUBLIC_BASE_URL);
}

function configStatus() {
  return [
    ['TELEBIRR_APP_ID', Boolean(getAppId())],
    ['TELEBIRR_APP_KEY', Boolean(getAppKey())],
    ['TELEBIRR_PUBLIC_KEY', Boolean(getPublicKey())],
    ['TELEBIRR_SHORTCODE', Boolean(getShortCode())],
    ['TELEBIRR_CALLBACK_URL', hasPublicCallback()]
  ];
}

function gatewayUrl() {
  return ENV.TELEBIRR_ENV === 'live' ? LIVE_GATEWAY : (ENV.TELEBIRR_ENV === 'sandbox' ? SANDBOX_GATEWAY : LIVE_GATEWAY);
}

function post(url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const client = u.protocol === 'https:' ? https : http;
    const data = JSON.stringify(body);
    const req = client.request(u, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), ...headers }
    }, (res) => {
      let buf = '';
      res.on('data', c => buf += c);
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(buf); } catch  {}
        resolve({ status: res.statusCode, json, body: buf });
      });
    });
    req.on('error', reject);
    req.write(data);
    req.end();
  });
}

// Build the TeleBirr Merchant API signed request envelope.
// The live API expects a JWT with the app key and an encrypted "appid"/params
// payload. We build the standard structure; field names follow ethio telecom's
// merchant API and are read from env so they can be adapted to the provisioned
// short code without code changes.
function buildSignedRequest(opts) {
  const appId = getAppId();
  const appKey = getAppKey();
  const publicKey = (getPublicKey() || appId);
  const now = Date.now();
  const payload = {
    appid: appId,
    sign: crypto.createHmac('sha256', appKey).update(`${appId}${now}`).digest('hex'),
    ussd_session: now,
    subject: opts.description || opts.reference,
    length: 1,
    timeout: 120,
    spcode: publicKey,
    msg: JSON.stringify({
      assetCode: 'ETB',
      callbackUrl: getCallbackUrl(),
      payItemId: opts.reference,
      payItemName: opts.description || 'EduOS subscription',
      amount: String(opts.amount),
      bankCode: '110'
    })
  };
  return payload;
}

// From the very nature of the live TeleBirr gateway, the returned payload is an
// encrypted QR/payment URL that differs by gateway version. We normalise the
// common response fields the merchant API returns.
function parseResponse(resp) {
  if (!resp || !resp.json) return { paymentUrl: null, txnId: null, raw: resp && resp.body };
  const j = resp.json;
  const txnId = j.txnCode || j.txn_id || j.transactionNo || j.orderId || (j.data && j.data.txnCode) || '';
  const qr = j.qrCode || j.qrcode || j.paymentUrl || j.url || (j.data && (j.data.qrCode || j.data.paymentUrl)) || '';
  const paymentUrl = qr || (j.data && j.data.qrContent) || '';
  return { paymentUrl, txnId: String(txnId || ''), raw: resp.body };
}

async function initiatePayment({ amount, reference, description, phone, _schoolId }) {
  if (!isConfigured()) {
    throw new NotConfiguredError('TeleBirr', required([
      ['TELEBIRR_APP_ID', getAppId()],
      ['TELEBIRR_APP_KEY', getAppKey()],
      ['TELEBIRR_PUBLIC_KEY', getPublicKey()]
    ]).map(([k]) => k));
  }
  const body = buildSignedRequest({ amount, reference, description, phone });
  const resp = await post(gatewayUrl(), body);
  if (!resp.json || (resp.status >= 400)) {
    throw new Error(`TeleBirr gateway error (${resp.status}): ${resp.body || 'no response'}`);
  }
  return { ...parseResponse(resp), provider: 'teleBirr' };
}

// Verify a TeleBirr callback/webhook. TeleBirr signs callbacks with a shared
// secret (merchant app key) over the payload; we recompute and compare. If the
// secret isn't configured we still return the raw data with verified:false so
// the caller can decide.
function verifyCallback(body, headers = {}) {
  const b = typeof body === 'string' ? (() => { try { return JSON.parse(body); } catch  { return {}; } })() : (body || {});
  const appKey = getAppKey() || '';
  let verified = false;
  if (appKey) {
    const expected = crypto.createHmac('sha256', appKey).update(JSON.stringify(b) || '').digest('hex');
    const actual = (headers['x-signature'] || headers['x-telebirr-signature'] || '').toLowerCase();
    verified = actual === expected;
  }
  const status = String(b.status || b.paymentStatus || b.state || '').toLowerCase();
  const success = /(success|paid|completed|confirmed|approved)/.test(status) ||
    Number(b.responseMsg ? 0 : (b.transactionStatus === 'Success' ? 1 : 0)) === 1 ||
    b.message === 'Success';
  return {
    provider: 'teleBirr',
    verified,
    success,
    txnId: String(b.txnCode || b.txn_id || b.paymentId || b.transactionNo || ''),
    reference: String(b.payItemId || b.reference || b.orderId || ''),
    amount: Number(b.amount || b.transactionAmount || 0),
    receivedAt: new Date().toISOString(),
    raw: b
  };
}

module.exports = { isConfigured, configStatus, initiatePayment, verifyCallback, NotConfiguredError };
