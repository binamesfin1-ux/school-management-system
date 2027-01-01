// CBE Birr / Commercial Bank of Ethiopia API client.
//
// Same contract as TeleBirr (isConfigured / configStatus / initiatePayment /
// verifyCallback) so the director checkout flow is provider-agnostic. The real
// CBE Birr merchant API is account-based and requires MFA; it activates the
// moment the credentials + a public callback URL are present. When absent we
// respond honestly (no fake success).

const crypto = require('crypto');
const https = require('https');
const http = require('http');

const ENV = process.env;

class NotConfiguredError extends Error {
  constructor(provider, missing) {
    super(`${provider} is not configured (missing: ${missing.join(', ')}). Add credentials + a public callback URL in the server .env to go live.`);
    this.name = 'NotConfiguredError';
    this.provider = provider;
    this.missing = missing;
  }
}

function required(list) {
  return list.filter(([_k, v]) => !v || String(v).trim() === '');
}

function isConfigured() {
  return required([
    ['CBE_USERNAME', ENV.CBE_USERNAME],
    ['CBE_PASSWORD', ENV.CBE_PASSWORD],
    ['CBE_CLIENT_ID', ENV.CBE_CLIENT_ID],
    ['CBE_CLIENT_SECRET', ENV.CBE_CLIENT_SECRET],
    ['CBE_CALLBACK_URL', ENV.CBE_CALLBACK_URL]
  ]).length === 0;
}

function configStatus() {
  return [
    ['CBE_USERNAME', Boolean(ENV.CBE_USERNAME)],
    ['CBE_PASSWORD', Boolean(ENV.CBE_PASSWORD)],
    ['CBE_CLIENT_ID', Boolean(ENV.CBE_CLIENT_ID)],
    ['CBE_CLIENT_SECRET', Boolean(ENV.CBE_CLIENT_SECRET)],
    ['CBE_CALLBACK_URL', Boolean(ENV.CBE_CALLBACK_URL)]
  ];
}

function gatewayUrl() {
  return ENV.CBE_ENV === 'sandbox'
    ? 'https://sandbox-api.cbe.com.et/rest/v1/auth/oauth2/token'
    : 'https://api.cbe.com.et/rest/v1/auth/oauth2/token';
}

function request(method, url, body, headers = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const client = u.protocol === 'https:' ? https : http;
    const data = body ? (typeof body === 'string' ? body : JSON.stringify(body)) : null;
    const req = client.request(u, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        ...headers
      }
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
    if (data) req.write(data);
    req.end();
  });
}

async function getToken() {
  const url = gatewayUrl();
  const resp = await request('POST', url, {
    grant_type: 'client_credentials',
    client_id: ENV.CBE_CLIENT_ID,
    client_secret: ENV.CBE_CLIENT_SECRET
  });
  if (!resp.json || !resp.json.access_token) {
    throw new Error(`CBE auth failed (${resp.status}): ${resp.body}`);
  }
  return resp.json.access_token;
}

async function initiatePayment({ amount, reference, description, _schoolId }) {
  if (!isConfigured()) {
    throw new NotConfiguredError('CBE Birr', required([
      ['CBE_USERNAME', ENV.CBE_USERNAME],
      ['CBE_PASSWORD', ENV.CBE_PASSWORD],
      ['CBE_CLIENT_ID', ENV.CBE_CLIENT_ID],
      ['CBE_CLIENT_SECRET', ENV.CBE_CLIENT_SECRET],
      ['CBE_CALLBACK_URL', ENV.CBE_CALLBACK_URL]
    ]).map(([k]) => k));
  }
  const token = await getToken();
  // CBE Birr order-initiation endpoint (account-based). Provisioned merchants
  // receive the exact order endpoint; we use the standard path.
  const orderUrl = ENV.CBE_ORDER_URL || 'https://api.cbe.com.et/rest/v1/payments/orders';
  const resp = await request('POST', orderUrl, {
    accountNumber: ENV.CBE_MERCHANT_ACCOUNT,
    amount: String(amount),
    currency: 'ETB',
    externalReference: reference,
    description: description || 'EduOS subscription',
    callbackUrl: ENV.CBE_CALLBACK_URL
  }, { Authorization: `Bearer ${token}` });
  const j = resp.json || {};
  return {
    paymentUrl: j.payUrl || j.paymentUrl || j.qrCode || '',
    txnId: String(j.orderId || j.transactionId || j.id || ''),
    provider: 'cbeBirr',
    raw: resp.body
  };
}

function callbackSecret() {
  return ENV.CBE_CALLBACK_SECRET || ENV.CBE_CLIENT_SECRET || '';
}

function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

function verifyCallback(body, headers = {}) {
  const b = typeof body === 'string' ? (() => { try { return JSON.parse(body); } catch  { return {}; } })() : (body || {});
  const secret = callbackSecret();
  let verified = false;
  if (secret) {
    const expected = crypto.createHmac('sha256', secret).update(JSON.stringify(b) || '').digest('hex');
    const actual = String(headers['x-cbe-signature'] || headers['x-cbe-birr-signature'] || '').toLowerCase();
    verified = Boolean(actual) && safeEqual(actual, expected);
  }
  const status = String(b.status || b.paymentStatus || b.state || '').toLowerCase();
  const success = /(success|paid|completed|confirmed|approved)/.test(status);
  return {
    provider: 'cbeBirr',
    verified,
    success,
    txnId: String(b.transactionId || b.orderId || b.reference || ''),
    reference: String(b.externalReference || b.reference || b.orderId || ''),
    amount: Number(b.amount || b.transactionAmount || 0),
    receivedAt: new Date().toISOString(),
    raw: b
  };
}

module.exports = { isConfigured, configStatus, initiatePayment, verifyCallback, NotConfiguredError };
