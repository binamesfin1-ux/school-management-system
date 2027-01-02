require('dotenv').config();
const { applyPublicUrl } = require('../config/publicUrl');
applyPublicUrl();

const mongoose = require('mongoose');
const { Admin, Student, Parent, SuperAdmin, School } = require('../models');
const { sendEmail, verifyMailer, isEmailConfigured, appUrl } = require('../utils/mailer');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const args = new Set(process.argv.slice(2));
const shouldSend = args.has('--send');
const showRecipients = args.has('--list');

function bail(message) {
  console.error(message);
  process.exit(1);
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase();
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function addAccount(map, account, kind) {
  const email = normalizeEmail(account.email);
  if (!EMAIL_RE.test(email)) return;

  if (!map.has(email)) {
    map.set(email, {
      email,
      names: new Set(),
      schools: new Set(),
      kinds: new Set(),
      accountIds: []
    });
  }

  const recipient = map.get(email);
  const name = String(account.fullName || `${account.firstName || ''} ${account.lastName || ''}`).trim();
  if (name) recipient.names.add(name);
  if (account.schoolName) recipient.schools.add(account.schoolName);
  recipient.kinds.add(kind);
  recipient.accountIds.push(String(account._id));
}

function buildMessage(recipient) {
  const name = recipient.names.size === 1 ? [...recipient.names][0] : '';
  const greeting = name ? `Hello ${name},` : 'Hello,';
  const schools = [...recipient.schools].filter(Boolean);
  const schoolLine = schools.length === 1
    ? `School: ${schools[0]}`
    : schools.length > 1
      ? 'Your account is connected to multiple schools on EduOS.'
      : '';
  const loginUrl = `${appUrl().replace(/\/+$/, '')}/login`;
  const subject = 'Welcome to EduOS — your account is registered';

  const text = `${greeting}

Welcome to EduOS.

Your account has been successfully registered and is active. You can sign in with the credentials you already use.${schoolLine ? `\n\n${schoolLine}` : ''}

${loginUrl}

If you were already using EduOS, no further action is needed. If you need help, contact your school administrator.

- EduOS Team`;

  const html = `
<div style="background:#0f172a;padding:32px 16px;font-family:Arial,Helvetica,sans-serif;color:#e5edf9">
  <div style="max-width:560px;margin:0 auto;background:#111c31;border:1px solid #26344d;border-radius:18px;padding:34px">
    <div style="font-size:24px;font-weight:800;letter-spacing:-.02em;color:#ffffff;margin-bottom:26px">EduOS</div>
    <p style="margin:0 0 14px;font-size:14px;line-height:1.7;color:#c7d4e8">${escapeHtml(greeting)}</p>
    <h1 style="margin:0 0 16px;font-size:28px;line-height:1.2;letter-spacing:-.03em;color:#ffffff">Welcome to EduOS</h1>
    <p style="margin:0 0 12px;font-size:14px;line-height:1.7;color:#c7d4e8">Your account has been successfully registered and is active. You can sign in with the credentials you already use.</p>
    ${schoolLine ? `<p style="margin:0 0 12px;font-size:13px;line-height:1.7;color:#94a9c7">${escapeHtml(schoolLine)}</p>` : ''}
    <p style="margin:24px 0 26px">
      <a href="${escapeHtml(loginUrl)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#3b82f6;color:#ffffff;text-decoration:none;font-size:14px;font-weight:700">Open EduOS</a>
    </p>
    <p style="margin:0 0 10px;font-size:13px;line-height:1.7;color:#94a9c7">If you were already using EduOS, no further action is needed.</p>
    <p style="margin:0;font-size:13px;line-height:1.7;color:#94a9c7">If you need help, contact your school administrator.</p>
    <p style="margin:26px 0 0;padding-top:18px;border-top:1px solid #26344d;font-size:12px;color:#7f93b1">- EduOS Team</p>
  </div>
</div>`.trim();

  return { subject, text, html };
}

async function loadRecipients() {
  const [admins, students, parents, superAdmins] = await Promise.all([
    Admin.find({ isActive: { $ne: false }, email: { $nin: ['', null] } })
      .select('_id fullName email schoolId role')
      .lean(),
    Student.find({
      status: 'active',
      isSuspended: { $ne: true },
      passwordHash: { $ne: '' },
      email: { $nin: ['', null] }
    })
      .select('_id firstName lastName email schoolId')
      .lean(),
    Parent.find({ email: { $nin: ['', null] } })
      .select('_id fullName email schoolId')
      .lean(),
    SuperAdmin.find({ email: { $nin: ['', null] } })
      .select('_id fullName email')
      .lean()
  ]);

  const schoolIds = [...new Set(
    [...admins, ...students, ...parents]
      .map((account) => String(account.schoolId || ''))
      .filter(Boolean)
  )];
  const schools = schoolIds.length
    ? await School.find({ _id: { $in: schoolIds } }).select('_id name').lean()
    : [];
  const schoolNames = new Map(schools.map((school) => [String(school._id), school.name]));
  const withSchool = (account) => ({
    ...account,
    schoolName: schoolNames.get(String(account.schoolId || '')) || ''
  });

  const recipients = new Map();
  admins.map(withSchool).forEach((account) => addAccount(recipients, account, 'staff'));
  students.map(withSchool).forEach((account) => addAccount(recipients, account, 'student'));
  parents.map(withSchool).forEach((account) => addAccount(recipients, account, 'parent'));
  superAdmins.forEach((account) => addAccount(recipients, account, 'superadmin'));

  return recipients;
}

async function main() {
  if (shouldSend && !isEmailConfigured()) {
    bail('Email is not configured. Set RESEND_API_KEY or BREVO_API_KEY, or SMTP_HOST/SMTP_USER/SMTP_PASS, in the server environment first.');
  }

  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/srms', {
    serverSelectionTimeoutMS: 15000
  });

  const recipients = await loadRecipients();
  const list = [...recipients.values()];

  if (!list.length) {
    console.log('No active registered users with a valid email address were found.');
    return;
  }

  console.log(`Found ${list.length} unique email address(es) across all registered accounts.`);
  if (showRecipients) {
    list.forEach((recipient) => console.log(`- ${recipient.email} (${[...recipient.kinds].join(', ')})`));
  }

  if (!shouldSend) {
    console.log('Dry run only. Re-run with --send to deliver the welcome emails.');
    return;
  }

  const check = await verifyMailer();
  if (!check.ok) bail(`Email verification failed: ${check.reason}`);

  let sent = 0;
  let failed = 0;
  const failures = [];

  for (let index = 0; index < list.length; index += 1) {
    const recipient = list[index];
    const message = buildMessage(recipient);
    const result = await sendEmail({ to: recipient.email, ...message });
    if (result.sent) {
      sent += 1;
    } else {
      failed += 1;
      failures.push({ email: recipient.email, error: result.error || 'Unknown error' });
    }

    if ((index + 1) % 25 === 0 || index + 1 === list.length) {
      console.log(`Progress: ${index + 1}/${list.length} · sent ${sent} · failed ${failed}`);
    }

    if (index + 1 < list.length) {
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  console.log(`Welcome emails complete. Sent: ${sent}. Failed: ${failed}.`);
  if (failures.length) {
    failures.forEach((failure) => console.error(`Failed: ${failure.email} — ${failure.error}`));
    process.exitCode = 1;
  }
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await mongoose.disconnect();
  });
