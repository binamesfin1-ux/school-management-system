// Production-ready emailer. Configure SMTP via env vars to send real email:
//   SMTP_HOST, SMTP_PORT, SMTP_SECURE, SMTP_USER, SMTP_PASS, MAIL_FROM, APP_URL
// When no SMTP is configured the message is printed to the server console so
// the flow is fully testable in local development. APP_URL is resolved from
// PUBLIC_URL.txt before this module loads, so links in other messages point at
// the current tunnel/host instead of localhost.

const FROM = process.env.MAIL_FROM || 'EduOS <no-reply@eduos.app>';

function appUrl() {
  return process.env.APP_URL || 'http://localhost:8080';
}
// Kept for existing importers (services/notify.js); APP_URL is resolved at boot.
const APP_URL = appUrl();

function isSmtpConfigured() {
  return Boolean(process.env.SMTP_HOST && process.env.SMTP_USER);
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

// Round-trips the SMTP credentials so a misconfiguration is caught up front
// (npm run test-email) instead of silently dropping a password reset.
async function verifyMailer() {
  if (!isSmtpConfigured()) {
    return { ok: false, reason: 'SMTP not configured (set SMTP_HOST + SMTP_USER)' };
  }
  try {
    await getTransport().verify();
    return { ok: true };
  } catch (err) {
    return { ok: false, reason: err.message };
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

  if (isSmtpConfigured()) {
    await getTransport().sendMail({ from: FROM, to, subject, text, html });
    return { sent: true };
  }

  // Dev fallback: no SMTP configured, log the code to the server console.
  console.log('\n[mailer] Password recovery code for', to);
  console.log(`[mailer] OTP (valid ${minutes} min):`, otp, '\n');
  return { sent: false, devOtp: otp };
}

// Generic plain send used for registration approval/rejection, welcome emails
// and notification fan-out. Falls back to console logging without SMTP.
async function sendEmail({ to, subject, text, html }) {
  if (!to) return { sent: false, error: 'No recipient' };
  if (isSmtpConfigured()) {
    try {
      await getTransport().sendMail({ from: FROM, to, subject, text, html: html || text });
      return { sent: true };
    } catch (e) {
      console.error('[mailer] send failed:', e.message);
      return { sent: false, error: e.message };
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

  if (isSmtpConfigured()) {
    try {
      await getTransport().sendMail({ from: FROM, to, subject, text, html: html || text });
      return { sent: true };
    } catch (e) {
      console.error('[mailer] send failed:', e.message);
      return { sent: false, error: e.message };
    }
  }
  console.log(`\n[mailer] To: ${to} | Subject: ${subject}`);
  console.log(`[mailer] BODY:\n${text}\n`);
  return { sent: false, error: null };
}
module.exports = { sendWelcomeWithCredentials, sendOtpEmail, sendEmail, verifyMailer, isSmtpConfigured, APP_URL, appUrl };
