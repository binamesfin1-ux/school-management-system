// Production-ready emailer.
//
// Two transport families are supported:
//   1. HTTPS email APIs — RESEND_API_KEY or BREVO_API_KEY. These work on
//      hosted platforms that block outbound SMTP ports (Render blocks 25, 465
//      and 587), so they are preferred whenever a key is configured.
//   2. SMTP — SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS. Ideal
//      for local development or a VPS where outbound SMTP is allowed.
//
// Pick explicitly with EMAIL_TRANSPORT=resend|brevo|smtp when more than one is
// configured. When nothing is configured the message is printed to the server
// console so the flow is fully testable in local development. APP_URL is
// resolved from PUBLIC_URL.txt before this module loads, so links in messages
// point at the current tunnel/host instead of localhost.

const axios = require('axios');

function fromAddress() {
  return process.env.MAIL_FROM || 'EduOS <no-reply@eduos.app>';
}

function appUrl() {
  return process.env.APP_URL || 'http://localhost:8080';
}
// Kept for existing importers (services/notify.js); APP_URL is resolved at boot.
const APP_URL = appUrl();

function nonEmpty(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function isSmtpConfigured(env = process.env) {
  return Boolean(nonEmpty(env.SMTP_HOST) && nonEmpty(env.SMTP_USER));
}

function resendKey(env = process.env) {
  return nonEmpty(env.RESEND_API_KEY);
}

function brevoKey(env = process.env) {
  return nonEmpty(env.BREVO_API_KEY);
}

// Returns 'resend' | 'brevo' | 'smtp' | ''. HTTP providers win by default
// because they work on hosts where SMTP is blocked; EMAIL_TRANSPORT overrides.
function emailProvider(env = process.env) {
  const explicit = nonEmpty(env.EMAIL_TRANSPORT).toLowerCase();
  if (explicit === 'resend') return resendKey(env) ? 'resend' : '';
  if (explicit === 'brevo') return brevoKey(env) ? 'brevo' : '';
  if (explicit === 'smtp') return isSmtpConfigured(env) ? 'smtp' : '';
  if (resendKey(env)) return 'resend';
  if (brevoKey(env)) return 'brevo';
  if (isSmtpConfigured(env)) return 'smtp';
  return '';
}

function isEmailConfigured(env = process.env) {
  return Boolean(emailProvider(env));
}

// One connection pool for the whole process instead of a new transporter per
// message, which leaked sockets when a school fanned out many notifications.
let transporter = null;
function getTransport() {
  if (!transporter) {
    const nodemailer = require('nodemailer');
    transporter = nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: parseInt(process.env.SMTP_PORT || '587', 10),
      secure: process.env.SMTP_SECURE === 'true',
      auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      connectionTimeout: 15000,
      greetingTimeout: 15000,
      socketTimeout: 45000
    });
  }
  return transporter;
}

// MAIL_FROM is conventionally `Name <address>`; Brevo wants the parts split.
function parseSender(from = fromAddress()) {
  const raw = String(from || '').trim();
  const match = raw.match(/^(.*?)\s*<\s*([^>]+)\s*>$/);
  if (match) {
    const name = match[1].trim().replace(/^["']|["']$/g, '');
    return { name: name || 'EduOS', email: match[2].trim() };
  }
  return { name: 'EduOS', email: raw || 'no-reply@eduos.app' };
}

function providerError(err) {
  const data = err?.response?.data;
  const detail = data?.message || data?.error || data?.name;
  if (detail) return typeof detail === 'string' ? detail : JSON.stringify(detail);
  return err?.message || 'Email API request failed';
}

async function sendViaHttp(provider, { to, subject, text, html }) {
  const timeout = 15000;
  if (provider === 'resend') {
    const res = await axios.post(
      'https://api.resend.com/emails',
      {
        from: fromAddress(),
        to: [to],
        subject,
        text,
        html: html || text
      },
      {
        headers: {
          Authorization: `Bearer ${resendKey()}`,
          'Content-Type': 'application/json'
        },
        timeout
      }
    );
    return { sent: true, provider, id: res.data?.id || '' };
  }
  if (provider === 'brevo') {
    const sender = parseSender();
    const res = await axios.post(
      'https://api.brevo.com/v3/smtp/email',
      {
        sender: { email: sender.email, name: sender.name },
        to: [{ email: to }],
        subject,
        textContent: text,
        htmlContent: html || text
      },
      {
        headers: {
          'api-key': brevoKey(),
          Accept: 'application/json',
          'Content-Type': 'application/json'
        },
        timeout
      }
    );
    return {
      sent: true,
      provider,
      id: res.data?.messageIds?.[0] || ''
    };
  }
  throw new Error(`Unsupported email provider: ${provider}`);
}

async function deliver({ to, subject, text, html }) {
  const provider = emailProvider();
  if (provider === 'resend' || provider === 'brevo') {
    return sendViaHttp(provider, { to, subject, text, html });
  }
  if (provider === 'smtp') {
    await getTransport().sendMail({ from: fromAddress(), to, subject, text, html: html || text });
    return { sent: true, provider: 'smtp' };
  }
  return null;
}

// Round-trips the configured provider so a misconfiguration is caught up front
// (npm run test-email, System Health) instead of silently dropping a password
// reset. Each HTTPS provider is checked through a read-only account endpoint so
// no test message is sent just to prove the credentials work.
async function verifyMailer() {
  const provider = emailProvider();
  if (!provider) {
    return { ok: false, reason: 'No email provider configured (set RESEND_API_KEY, BREVO_API_KEY, or SMTP_HOST + SMTP_USER)' };
  }
  if (provider === 'smtp') {
    try {
      await getTransport().verify();
      return { ok: true, provider };
    } catch (err) {
      return { ok: false, provider, reason: err.message };
    }
  }
  try {
    if (provider === 'resend') {
      await axios.get('https://api.resend.com/domains?limit=1', {
        headers: { Authorization: `Bearer ${resendKey()}` },
        timeout: 8000
      });
      return { ok: true, provider };
    }
    await axios.get('https://api.brevo.com/v3/account', {
      headers: { 'api-key': brevoKey(), Accept: 'application/json' },
      timeout: 8000
    });
    return { ok: true, provider };
  } catch (err) {
    // Resend "Sending access" keys can send mail but cannot list domains; the
    // API still identifies them as a restricted-but-valid key.
    const body = err?.response?.data;
    const restricted = `${body?.name || ''} ${body?.message || ''}`;
    if (provider === 'resend'
      && [401, 403].includes(err?.response?.status)
      && /restricted|only send|sending access/i.test(restricted)) {
      return { ok: true, provider };
    }
    return { ok: false, provider, reason: providerError(err) };
  }
}

function escapeHtml(value) {
  return String(value == null ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));
}

// Six-digit one-time code for email account recovery. The code itself is the
// secret; there is deliberately no reset link in this message, so an emailed
// code cannot be turned into a password reset without typing it in the app.
async function sendOtpEmail({ to, otp, fullName, username, expiresInMinutes = 10 }) {
  if (!to) return { sent: false, error: 'No recipient' };
  const minutes = Number.isFinite(Number(expiresInMinutes))
    ? Math.max(1, Math.round(Number(expiresInMinutes)))
    : 10;
  const name = String(fullName || '').trim();
  const accountName = String(username || '').trim();
  const subject = 'Your EduOS verification code';
  const text = `Hello ${name},

Use this 6-digit verification code to recover your EduOS account${accountName ? ` (username: ${accountName})` : ''}:

${otp}

This code expires in ${minutes} minutes and can only be used once.
If you did not request it, you can safely ignore this email — nobody can reset your password without this code.

- EduOS Team`;
  const html = `<p>Hello ${escapeHtml(name)},</p>
<p>Use this 6-digit verification code to recover your EduOS account${accountName ? ` (<strong>username:</strong> ${escapeHtml(accountName)})` : ''}:</p>
<p style="font-size:28px;font-weight:700;letter-spacing:8px;font-family:monospace;margin:18px 0;">${escapeHtml(otp)}</p>
<p>This code expires in ${minutes} minutes and can only be used once.
If you did not request it, you can safely ignore this email — nobody can reset your password without this code.</p>
<p>- EduOS Team</p>`;

  if (isEmailConfigured()) {
    try {
      await deliver({ to, subject, text, html });
      return { sent: true };
    } catch (err) {
      console.error('[mailer] send failed:', providerError(err));
      throw new Error(providerError(err));
    }
  }

  // Dev fallback: no provider configured, log the code to the server console.
  console.log('\n[mailer] Password recovery code for', to);
  console.log(`[mailer] OTP (valid ${minutes} min):`, otp, '\n');
  return { sent: false, devOtp: otp };
}

// Generic plain send used for registration approval/rejection, welcome emails
// and notification fan-out. Falls back to console logging without a provider.
async function sendEmail({ to, subject, text, html }) {
  if (!to) return { sent: false, error: 'No recipient' };
  if (isEmailConfigured()) {
    try {
      await deliver({ to, subject, text, html: html || text });
      return { sent: true };
    } catch (err) {
      const message = providerError(err);
      console.error('[mailer] send failed:', message);
      return { sent: false, error: message };
    }
  }
  console.log(`[mailer] To: ${to} | Subject: ${subject}`);
  console.log(`[mailer] BODY:\n${text}\n`);
  return { sent: false, error: null };
}

async function sendWelcomeWithCredentials({ to, fullName, username, password, portal, appUrlBase }) {
  if (!to) return { sent: false, error: 'No recipient' };
  const baseUrl = String(appUrlBase || appUrl()).replace(/\/+$/, '');
  // Send people straight to the sign-in form. The app root redirects a
  // signed-out visitor to the marketing/welcome page, which is one extra
  // confusing step between "open the link we emailed you" and actually signing in.
  const url = `${baseUrl}/login`;
  const subject = 'Your EduOS account credentials';
  const text = `Hello ${fullName || ''},

Your account has been created on EduOS.

Login details:
- Username: ${username}
- Temporary password: ${password}
- Portal: ${portal || 'School Portal'}

You must change your password on first login.

Sign in here: ${url}

- EduOS Team`;
  const html = `<p>Hello ${fullName || ''},</p>
<p>Your account has been created on EduOS.</p>
<p><strong>Login details:</strong></p>
<ul>
  <li><strong>Username:</strong> ${username}</li>
  <li><strong>Temporary password:</strong> ${password}</li>
  ${portal ? `<li><strong>Portal:</strong> ${portal}</li>` : ''}
</ul>
<p>You must change your password on first login.</p>
<p><a href="${url}">Sign in here</a></p>
<p>- EduOS Team</p>`;

  if (isEmailConfigured()) {
    try {
      await deliver({ to, subject, text, html });
      return { sent: true };
    } catch (err) {
      const message = providerError(err);
      console.error('[mailer] send failed:', message);
      return { sent: false, error: message };
    }
  }
  console.log(`\n[mailer] To: ${to} | Subject: ${subject}`);
  console.log(`[mailer] BODY:\n${text}\n`);
  return { sent: false, error: null };
}

module.exports = {
  sendWelcomeWithCredentials,
  sendOtpEmail,
  sendEmail,
  verifyMailer,
  isSmtpConfigured,
  isEmailConfigured,
  emailProvider,
  parseSender,
  APP_URL,
  appUrl
};
