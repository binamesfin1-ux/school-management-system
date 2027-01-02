// Prove outbound email works, end to end.
//
//   npm run test-email -- you@example.com
//
// With SMTP_* configured in server/.env this connects to your real provider
// (verify + send). With nothing configured (or SMTP_HOST=ethereal) it spins up
// a throwaway Ethereal inbox, sends through the same mailer, and prints a
// preview link — so the pipeline is testable before you own any credentials.
require('dotenv').config();
const { applyPublicUrl } = require('../config/publicUrl');
applyPublicUrl();

const nodemailer = require('nodemailer');
const mailer = require('../utils/mailer');

const to = process.argv[2] || process.env.MAIL_TEST_TO;

function bail(msg) {
  console.error(msg);
  process.exit(1);
}

async function main() {
  if (!to) bail('Usage: npm run test-email -- you@example.com');

  const provider = mailer.emailProvider();
  const useEthereal = !provider || process.env.SMTP_HOST === 'ethereal';
  const appUrl = mailer.appUrl();
  console.log(`App URL used in links: ${appUrl}`);

  if (!useEthereal) {
    const check = await mailer.verifyMailer();
    if (!check.ok) bail(`Email verification failed (${provider}): ${check.reason}`);
    console.log(provider === 'smtp'
      ? `SMTP connection OK (${process.env.SMTP_HOST}:${process.env.SMTP_PORT || 587})`
      : `Email API verified (${provider})`);
    const res = await mailer.sendEmail({
      to,
      subject: 'EduOS test email',
      text: `Email is working. Your app URL is ${appUrl}`
    });
    if (!res.sent) bail(`Send failed: ${res.error || 'unknown error'}`);
    console.log(`Sent a real email to ${to}. Check that inbox (and the spam folder).`);
    return;
  }

  const account = await nodemailer.createTestAccount();
  const transport = nodemailer.createTransport({
    host: 'smtp.ethereal.email',
    port: 587,
    secure: false,
    auth: { user: account.user, pass: account.pass }
  });
  const info = await transport.sendMail({
    from: 'EduOS <no-reply@eduos.app>',
    to,
    subject: 'EduOS test email (Ethereal preview)',
    text: `No SMTP configured, so this went to an Ethereal preview inbox.\nYour app URL is ${appUrl}\n\nAdd SMTP_* to server/.env to send real email.`
  });
  console.log('Ethereal preview (open in a browser):', nodemailer.getTestMessageUrl(info));
}

main().catch(err => bail(err.message));
