// ---------------------------------------------------------------------------
// Notification audience + recipient scoping.
//
// Shared by the Notification Center routes and the BnexusAI notification tools
// so both always agree on who may see a notification: recipient type, explicit
// recipient id, group audience codes and platform owner notices.
// ---------------------------------------------------------------------------

const { PlatformAnnouncement, TeacherAssignment } = require('../models');

// Synthetic id prefix for owner notices surfaced in the staff bell. They are
// not Notification rows, so mark-read recognises the prefix and records the
// reader on the announcement itself.
const PLATFORM_PREFIX = 'platform_ann_';

function platformNoticeQuery(session) {
  const now = new Date();
  return {
    status: 'published',
    audience: { $in: ['all_schools', 'directors', 'staff'] },
    $and: [
      { $or: [{ schoolId: null }, { schoolId: session.school_id }] },
      { $or: [{ expiresAt: null }, { expiresAt: { $gt: now } }] }
    ]
  };
}

async function platformNotifications(session, adminId) {
  const role = session.liveRole || session.role;
  if (role !== 'admin' && role !== 'director') return [];
  const notices = await PlatformAnnouncement.find(platformNoticeQuery(session))
    .sort({ pinned: -1, publishedAt: -1, createdAt: -1 })
    .limit(100)
    .lean();
  return notices.map((a) => ({
    _id: `${PLATFORM_PREFIX}${a._id}`,
    title: a.title,
    content: a.body,
    type: 'announcement',
    link: '/admin/ads',
    createdAt: a.publishedAt || a.createdAt,
    pinned: !!a.pinned,
    platform: true,
    isRead: (a.readBy || []).includes(String(adminId))
  }));
}

// audience codes a user can be matched against
function studentAudiences(student) {
  const codes = ['all_students'];
  if (student && student.grade != null) codes.push(`grade_${student.grade}`);
  return codes;
}

async function adminAudiences(session) {
  const codes = ['all_teachers', 'admin'];
  // requireAdmin records the database role on `liveRole`; the token's copy can
  // be stale after a promotion or reassignment.
  const role = session.liveRole || session.role;
  if (role === 'admin' || role === 'director') codes.push('school_admin');
  // Announcements target plural kind codes (homeroom_teachers, subject_teachers)
  // while an account's role is singular. Interpolating the role produced
  // homeroom_teacher_teachers / subject_teacher_teachers, which no announcement
  // ever carries, so teachers never saw messages aimed at their kind.
  if (role === 'homeroom_teacher') codes.push('homeroom_teachers');
  if (role === 'subject_teacher') codes.push('subject_teachers');
  // Admins and directors oversee every staff group, so they see both kinds too.
  if (role === 'admin' || role === 'director') codes.push('homeroom_teachers', 'subject_teachers');
  if (session.homeroom_grade != null) codes.push(`grade_${session.homeroom_grade}`);
  // Include assignment-based roles in case session lacks them.
  try {
    const assignments = await TeacherAssignment.find({ adminId: session.admin_id, schoolId: session.school_id });
    for (const a of assignments) {
      codes.push(a.assignmentType === 'homeroom' ? 'homeroom_teachers' : 'subject_teachers');
      if (a.gradeLevel != null) codes.push(`grade_${a.gradeLevel}`);
    }
  } catch { /* non-fatal */ }
  return codes;
}

// Does this notification apply to the given user (audiences map + recipientId)?
function matches(notif, myId, myAudiences) {
  if (notif.recipientId && notif.recipientId !== myId) return false;
  if (!notif.recipientId) {
    // group / broadcast notification
    if (notif.audiences && notif.audiences.length) {
      return myAudiences.some(a => notif.audiences.includes(a));
    }
    // legacy: a non-targeted student notification = broadcast to all students
    return true;
  }
  return true;
}

function visibleQuery(recipientType) {
  return { $or: [{ recipientType }, { recipientType: 'all' }] };
}

function applyTargetFilter(notifications, myId, myAudiences) {
  return notifications.filter(n => matches(n, myId, myAudiences));
}

// A director broadcasts ads, so the author must not receive their own message
// back in the staff bell. Legacy ads have no owner; they are treated the same
// way rather than reappearing for every director on every reload.
function isOwnAd(notif, myId) {
  return notif.type === 'ad' && (!notif.createdBy || String(notif.createdBy) === String(myId));
}

module.exports = {
  PLATFORM_PREFIX,
  platformNoticeQuery,
  platformNotifications,
  studentAudiences,
  adminAudiences,
  matches,
  visibleQuery,
  applyTargetFilter,
  isOwnAd
};
