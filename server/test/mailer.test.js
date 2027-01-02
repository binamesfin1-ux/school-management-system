const { test } = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const {
  sendOtpEmail,
  sendWelcomeWithCredentials,
  sendEmail,
  verifyMailer,
  emailProvider,
  parseSender,
  isEmailConfigured
} = require('../src/utils/mailer');

test('OTP email carries the six-digit code with its expiry, not a reset link', async () => {
  const saved = { SMTP_HOST: process.env.SMTP_HOST, SMTP_USER: process.env.SMTP_USER };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  const logged = [];
  const originalLog = console.log;
  console.log = (...args) => { logged.push(args.join(' ')); };

  try {
    const result = await sendOtpEmail({
      to: 'student@example.com',
      otp: '042917',
      fullName: 'Test Student',
      username: 'STU1001',
      expiresInMinutes: 10
    });
    assert.equal(result.sent, false);
    assert.equal(result.devOtp, '042917');
    assert.match(logged.join('\n'), /042917/);
    assert.match(logged.join('\n'), /valid 10 min/);
  } finally {
    console.log = originalLog;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('HTTPS email APIs are selected when configured and SMTP is not required on hosts that block SMTP', async () => {
  const provider = emailProvider({ EMAIL_TRANSPORT: 'resend', RESEND_API_KEY: 're_test' });
  assert.equal(provider, 'resend');
  assert.equal(emailProvider({ BREVO_API_KEY: 'xkeysib-test' }), 'brevo');
  assert.equal(emailProvider({ EMAIL_TRANSPORT: 'brevo', BREVO_API_KEY: 'xkeysib-test' }), 'brevo');
  assert.equal(emailProvider({ SMTP_HOST: 'smtp.gmail.com', SMTP_USER: 'a@b.c' }), 'smtp');
  assert.equal(emailProvider({}), '');
  assert.equal(isEmailConfigured({ RESEND_API_KEY: 're_test' }), true);
  assert.deepEqual(parseSender('EduOS <support@example.com>'), {
    name: 'EduOS',
    email: 'support@example.com'
  });
});

test('Resend provider sends mail over HTTPS and verifies its key', async () => {
  const saved = {
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    BREVO_API_KEY: process.env.BREVO_API_KEY,
    EMAIL_TRANSPORT: process.env.EMAIL_TRANSPORT,
    MAIL_FROM: process.env.MAIL_FROM
  };
  const originalPost = axios.post;
  const originalGet = axios.get;
  const posts = [];
  process.env.RESEND_API_KEY = 're_test_key';
  process.env.BREVO_API_KEY = '';
  process.env.EMAIL_TRANSPORT = '';
  process.env.MAIL_FROM = 'EduOS <support@example.com>';
  axios.post = async (url, body, config) => {
    posts.push({ url, body, config });
    return { data: { id: 'email-1' } };
  };
  axios.get = async () => ({ data: { data: [] } });
  try {
    const check = await verifyMailer();
    assert.equal(check.ok, true);
    assert.equal(check.provider, 'resend');
    const res = await sendEmail({
      to: 'student@example.com',
      subject: 'Hello',
      text: 'Plain body'
    });
    assert.equal(res.sent, true);
    assert.equal(posts.length, 1);
    assert.equal(posts[0].url, 'https://api.resend.com/emails');
    assert.equal(posts[0].config.headers.Authorization, 'Bearer re_test_key');
    assert.deepEqual(posts[0].body.to, ['student@example.com']);
  } finally {
    axios.post = originalPost;
    axios.get = originalGet;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('welcome email signs in through the login route even when the base URL has a trailing slash', async () => {
  const saved = { SMTP_HOST: process.env.SMTP_HOST, SMTP_USER: process.env.SMTP_USER };
  delete process.env.SMTP_HOST;
  delete process.env.SMTP_USER;
  const logged = [];
  const originalLog = console.log;
  console.log = (...args) => { logged.push(args.join(' ')); };

  try {
    const result = await sendWelcomeWithCredentials({
      to: 'student@example.com',
      fullName: 'Test Student',
      username: 'STU1001',
      password: 'temporary-password',
      portal: 'Student Portal',
      appUrlBase: 'https://school.example.com/'
    });
    assert.equal(result.sent, false);
    const output = logged.join('\n');
    assert.match(output, /https:\/\/school\.example\.com\/login/);
    assert.doesNotMatch(output, /school\.example\.com\/\/login/);
  } finally {
    console.log = originalLog;
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
