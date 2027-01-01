// Central "alert one person, and only in the ways they allow" helper.
//
// Every event that fans out an alert used to write its own Notification row and
// its own WebSocket frame, so nothing could be switched off and email was never
// sent. Both channels now route through here, and a single row in
// NotificationPreference opts a user out of a category or of a whole channel.
const { Notification, NotificationPreference, Admin, Student, Parent } = require('../models');
const { sendEmail, APP_URL } = require('../utils/mailer');
const { sendTo } = require('../ws');

// The switches the Profile page renders. Kept in one place so the server and the
// client agree on the set.
const CATEGORIES = ['resources', 'absence', 'reports', 'general'];

function allows(pref, category) {
  if (!pref) return { inApp: true, email: true };
  const off = !!(pref.categories && pref.categories[category] === false);
  return {
    inApp: pref.inAppEnabled !== false && !off,
    email: pref.emailEnabled !== false && !off
  };
}

async function prefsForMany(schoolId, userType, userIds) {
  const ids = [...new Set((userIds || []).map(String).filter(Boolean))];
  if (!ids.length) return new Map();
  const rows = await NotificationPreference.find({ schoolId, userType, userId: { $in: ids } }).lean();
  return new Map(rows.map(r => [String(r.userId), r]));
}

// Alert a single account over whichever channels its preferences leave open.
// `email` is the address on the account (preferences may carry a different one);
// both are optional, and a channel is skipped when it has nowhere to send.
async function notifyUser({ schoolId, userType, userId, email = '', type = 'system', category = 'general', title, content, link = '' }) {
  let pref = null;
  try {
    pref = await NotificationPreference.findOne({ schoolId, userType, userId }).lean();
  } catch (err) {
    console.error('[notify] preference lookup failed:', err.message);
  }
  const allow = allows(pref, category);
  const result = { inApp: false, email: false };
  if (allow.inApp) {
    try {
      const notif = await Notification.create({
        schoolId, type, title, content, link,
        recipientType: userType === 'admin' ? 'admin' : userType === 'parent' ? 'parent' : 'student',
        recipientId: userId
      });
      sendTo(schoolId, userType, userId, { type: 'notification', notification: notif });
      result.inApp = true;
    } catch (err) {
      console.error('[notify] in-app create failed:', err.message);
    }
  }
  const to = email || (pref && pref.email) || '';
  if (allow.email && to) {
    sendEmail({
      to,
      subject: title || 'EduOS notification',
      text: `${content}${link ? `\n\n${APP_URL}${link}` : ''}`
    }).catch(err => console.error('[notify] email failed:', err.message));
    result.email = true;
  }
  return result;
}

// Same as notifyUser for a batch, but the preference rows are fetched in one
// query instead of one per recipient.
async function notifyMany({ schoolId, userType, recipients, type = 'system', category = 'general', title, content, link = '', inApp = true }) {
  const ids = (recipients || []).map(r => String(r.userId)).filter(Boolean);
  if (!ids.length) return;
  let prefs = new Map();
  try {
    prefs = await prefsForMany(schoolId, userType, ids);
  } catch (err) {
    console.error('[notify] preference batch failed:', err.message);
  }
  for (const r of recipients) {
    const pref = prefs.get(String(r.userId));
    const allow = allows(pref, category);
    if (allow.inApp && inApp) {
      try {
        const notif = await Notification.create({
          schoolId, type, title, content, link,
          recipientType: userType === 'admin' ? 'admin' : userType === 'parent' ? 'parent' : 'student',
          recipientId: String(r.userId)
        });
        sendTo(schoolId, userType, r.userId, { type: 'notification', notification: notif });
      } catch (err) {
        console.error('[notify] in-app create failed:', err.message);
      }
    }
    const to = r.email || (pref && pref.email) || '';
    if (allow.email && to) {
      sendEmail({
        to,
        subject: title || 'EduOS notification',
        text: `${content}${link ? `\n\n${APP_URL}${link}` : ''}`
      }).catch(err => console.error('[notify] email failed:', err.message));
    }
  }
}

// Preference rows are the resolved view of the model, so the Profile page never
// has to know which defaults are implicit.
async function preferencesFor(schoolId, userType, userId) {
  const row = await NotificationPreference.findOne({ schoolId, userType, userId }).lean();
  return resolvePreferences(row);
}

async function savePreferences({ schoolId, userType, userId, email, emailEnabled, inAppEnabled, categories }) {
  const update = { updatedAt: new Date() };
  if (typeof emailEnabled === 'boolean') update.emailEnabled = emailEnabled;
  if (typeof inAppEnabled === 'boolean') update.inAppEnabled = inAppEnabled;
  if (email !== undefined) update.email = String(email || '').slice(0, 200);
  if (categories && typeof categories === 'object') {
    const clean = {};
    for (const key of CATEGORIES) {
      if (typeof categories[key] === 'boolean') clean[key] = categories[key];
    }
    update.categories = clean;
  }
  const row = await NotificationPreference.findOneAndUpdate(
    { schoolId, userType, userId },
    { $set: update, $setOnInsert: { schoolId, userType, userId } },
    { returnDocument: 'after', upsert: true, lean: true }
  );
  return resolvePreferences(row);
}

function resolvePreferences(row) {
  const categories = {};
  for (const key of CATEGORIES) {
    categories[key] = !(row && row.categories && row.categories[key] === false);
  }
  return {
    email: (row && row.email) || '',
    emailEnabled: !row || row.emailEnabled !== false,
    inAppEnabled: !row || row.inAppEnabled !== false,
    categories
  };
}

// Address every staff member whose job matches one of `roles`, respecting each
// one's preferences. Replaces the older notifyAdminRoles(), which wrote in-app
// rows but never emailed and had no opt-out.
async function notifyRoles({ schoolId, roles, category = 'general', type = 'system', title, content, link = '', inApp = true, excludeUserIds = [] }) {
  const wanted = [...new Set((roles || []).filter(Boolean))];
  if (!wanted.length) return;
  const excluded = new Set((excludeUserIds || []).map(String));
  let admins = [];
  try {
    admins = await Admin.find({ schoolId, role: { $in: wanted } }).select('_id email');
  } catch (err) {
    console.error('[notify] role lookup failed:', err.message);
    return;
  }
  await notifyMany({
    schoolId,
    userType: 'admin',
    category, type, title, content, link, inApp,
    recipients: admins
      .filter(a => !excluded.has(String(a._id)))
      .map(a => ({ userId: String(a._id), email: a.email }))
  });
}

// Fan an alert out to a school's students (optionally a grade/section/stream),
// respecting each account's preferences. userId is the student's `studentId`
// string, the same identifier the student portal and WebSocket layer key on.
// The class filters matter for assignments: a section-only task must not alert
// students who cannot see it.
async function notifyStudentAccounts({ schoolId, grade, section, stream, category = 'general', type = 'system', title, content, link = '', inApp = true }) {
  // No email filter: an account with no address still gets the in-app alert.
  // notifyMany skips only the email channel when there is nowhere to send it.
  const filter = { schoolId };
  if (grade) filter.grade = grade;
  if (section) filter.section = section;
  if (stream) filter.stream = stream;
  const students = await Student.find(filter).select('studentId email grade section stream').lean();
  if (!students.length) return;
  await notifyMany({
    schoolId,
    userType: 'student',
    category, type, title, content, link, inApp,
    recipients: students.map(s => ({ userId: s.studentId, email: s.email }))
  });
}

// Fan an alert out to parents linked to one or more of the given students,
// respecting each account's preferences. userId is the parent `username`.
async function notifyParentAccounts({ schoolId, studentIds, category = 'general', type = 'system', title, content, link = '' }) {
  const ids = (studentIds || []).map(String).filter(Boolean);
  // No email filter: in-app alerts do not need an address (see above).
  const filter = { schoolId };
  if (ids.length) filter.studentIds = { $in: ids };
  const parents = await Parent.find(filter).select('username email').lean();
  if (!parents.length) return;
  await notifyMany({
    schoolId,
    userType: 'parent',
    category, type, title, content, link,
    recipients: parents.map(p => ({ userId: p.username, email: p.email }))
  });
}

module.exports = {
  CATEGORIES,
  allows,
  notifyUser,
  notifyMany,
  notifyRoles,
  notifyStudentAccounts,
  notifyParentAccounts,
  preferencesFor,
  savePreferences,
  resolvePreferences
};