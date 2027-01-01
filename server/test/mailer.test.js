const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sendOtpEmail, sendWelcomeWithCredentials } = require('../src/utils/mailer');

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
