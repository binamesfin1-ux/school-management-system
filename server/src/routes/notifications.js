const express = require('express');
const router = express.Router();
const { Notification, StudentWarning, FamilyMessage, Student, PlatformAnnouncement } = require('../models');
const { requireStudent, requireAdmin, requireParent } = require('../middleware/auth');
const {
  PLATFORM_PREFIX,
  platformNoticeQuery,
  platformNotifications,
  studentAudiences,
  adminAudiences,
  matches,
  visibleQuery,
  applyTargetFilter,
  isOwnAd
} = require('../services/notificationAudience');

// ---------------- Students ----------------
router.get('/', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = parseInt(req.query.offset) || 0;
  try {
    const student = await require('mongoose').model('Student').findOne({ schoolId: school_id, studentId: student_id }).lean();
    const myAudiences = studentAudiences(student);
    const q = { schoolId: school_id, ...visibleQuery('student') };
    let all = await Notification.find(q)
      .sort({ createdAt: -1 })
      // offset/limit applied after filtering for target-specific reads
      .lean();
    all = applyTargetFilter(all, student_id, myAudiences);
    const total = all.length;
    const notifications = all.slice(offset, offset + limit);
    notifications.forEach(n => {
      n.isRead = n.readBy && n.readBy.includes(student_id);
      delete n.readBy;
      delete n.audiences;
      delete n.recipientType;
    });
    const unreadWarnings = await StudentWarning.find({ schoolId: school_id, studentId: student_id, isRead: false });
    const unreadCount = notifications.filter(n => !n.isRead).length + unreadWarnings.length;
    res.json({ notifications, unreadWarnings, unreadCount, total });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Admins & Teachers ----------------
router.get('/admin', requireAdmin, async (req, res) => {
  const { school_id, admin_id } = req.session;
  const limit = Math.min(parseInt(req.query.limit) || 50, 200);
  const offset = parseInt(req.query.offset) || 0;
  try {
    const myAudiences = await adminAudiences(req.session);
    const q = { schoolId: school_id, ...visibleQuery('admin') };
    const adminKey = String(admin_id);
    let all = await Notification.find(q).sort({ createdAt: -1 }).lean();
    all = applyTargetFilter(all, adminKey, myAudiences)
      .filter((n) => !isOwnAd(n, adminKey))
      .map((n) => ({
        ...n, isRead: (n.readBy || []).includes(adminKey)
      }));
    const notices = await platformNotifications(req.session, adminKey);
    // Owner notices stay above the school feed; both are paged together so the
    // bell can say "view more" without duplicating the same notice.
    all = [...notices, ...all];
    const total = all.length;
    const unreadCount = all.filter((n) => !n.isRead).length;
    const notifications = all.slice(offset, offset + limit).map((n) => {
      const copy = { ...n };
      delete copy.readBy;
      delete copy.audiences;
      delete copy.recipientType;
      delete copy.platform;
      return copy;
    });
    res.json({ notifications, unreadWarnings: [], unreadCount, total });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Mark read (students) ----------------
router.post('/mark_read', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  const { notificationId, warningId } = req.body || {};
  try {
    if (notificationId) {
      await Notification.updateOne({ _id: notificationId, schoolId: school_id }, { $addToSet: { readBy: student_id } });
    }
    if (warningId) {
      await StudentWarning.updateOne({ _id: warningId, schoolId: school_id, studentId: student_id }, { isRead: true });
    }
    if (!notificationId && !warningId) {
      const student = await require('mongoose').model('Student').findOne({ schoolId: school_id, studentId: student_id }).lean();
      const myAudiences = studentAudiences(student);
      const q = { schoolId: school_id, ...visibleQuery('student') };
      let all = await Notification.find(q).lean();
      all = applyTargetFilter(all, student_id, myAudiences);
      await Notification.updateMany({ _id: { $in: all.map(n => n._id) } }, { $addToSet: { readBy: student_id } });
      await StudentWarning.updateMany({ schoolId: school_id, studentId: student_id }, { isRead: true });
    }
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Parents ----------------

// In-app alerts written via notifyUser/notifyMany are stored as parent-targeted
// Notification rows (recipientType 'parent', recipientId = the parent username;
// rows written before that mapping are 'all' + recipientId). The family-message
// threads below are a separate inbox: a parent sees both. Without the merge, an
// event or an exam-schedule change was sent as email, stored as a Notification,
// and then never surfaced in the family portal at all.
router.get('/parent', requireParent, async (req, res) => {
  const school_id = req.session.school_id;
  const parentKey = `parent:${req.session.username}`;
  try {
    const studentIds = req.parent.studentIds || [];
    const students = await Student.find({ schoolId: school_id, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section');
    const notifications = [];
    let unreadCount = 0;
    for (const s of students) {
      const unread = await FamilyMessage.countDocuments({
        schoolId: school_id, studentId: s.studentId,
        senderType: { $ne: 'parent' }, readBy: { $nin: [parentKey] }
      });
      const last = await FamilyMessage.findOne({ schoolId: school_id, studentId: s.studentId }).sort({ createdAt: -1 });
      unreadCount += unread;
      notifications.push({
        _id: `family_${s.studentId}`, title: `Messages · ${s.firstName} ${s.lastName}`,
        content: last ? (last.isVoice ? 'New voice message' : last.content || 'New message') : 'View your family messages',
        isRead: unread === 0, type: 'family', schoolId: school_id,
        studentId: s.studentId, createdAt: last ? last.createdAt : s.createdAt
      });
    }

    const notifs = await Notification.find({
      schoolId: school_id,
      // 'all' covers rows stored before parents had their own recipientType.
      recipientType: { $in: ['parent', 'all'] },
      recipientId: req.session.username
    }).sort({ createdAt: -1 }).limit(50).lean();
    const appNotifs = notifs.map(n => {
      const isRead = n.readBy && n.readBy.includes(parentKey);
      delete n.readBy;
      delete n.audiences;
      delete n.recipientType;
      return { ...n, isRead };
    });
    unreadCount += appNotifs.filter(n => !n.isRead).length;

    res.json({ notifications: [...appNotifs, ...notifications], unreadWarnings: [], unreadCount, total: notifications.length + appNotifs.length });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Mark read (parents) ----------------
router.post('/parent/mark_read', requireParent, async (req, res) => {
  const school_id = req.session.school_id;
  const parentKey = `parent:${req.session.username}`;
  try {
    const { notificationId } = req.body || {};
    const match = notificationId
      ? { _id: notificationId, schoolId: school_id, recipientId: req.session.username }
      : { schoolId: school_id, recipientId: req.session.username, recipientType: { $in: ['parent', 'all'] } };
    await Notification.updateMany(match, { $addToSet: { readBy: parentKey } });
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------- Mark read (admins & teachers) ----------------
router.post('/admin/mark_read', requireAdmin, async (req, res) => {
  const { school_id, admin_id } = req.session;
  const { notificationId } = req.body || {};
  try {
    const adminKey = String(admin_id);
    if (notificationId) {
      if (String(notificationId).startsWith(PLATFORM_PREFIX)) {
        const id = String(notificationId).slice(PLATFORM_PREFIX.length);
        await PlatformAnnouncement.updateOne(
          { _id: id, ...platformNoticeQuery(req.session) },
          { $addToSet: { readBy: adminKey } }
        );
      } else {
        await Notification.updateOne({ _id: notificationId, schoolId: school_id }, { $addToSet: { readBy: adminKey } });
      }
    } else {
      const myAudiences = await adminAudiences(req.session);
      const q = { schoolId: school_id, ...visibleQuery('admin') };
      let all = await Notification.find(q).lean();
      all = applyTargetFilter(all, adminKey, myAudiences).filter((n) => !isOwnAd(n, adminKey));
      await Notification.updateMany({ _id: { $in: all.map(n => n._id) } }, { $addToSet: { readBy: adminKey } });
      const notices = await PlatformAnnouncement.find(platformNoticeQuery(req.session)).select('_id').lean();
      if (notices.length) {
        await PlatformAnnouncement.updateMany(
          { _id: { $in: notices.map(n => n._id) } },
          { $addToSet: { readBy: adminKey } }
        );
      }
    }
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
