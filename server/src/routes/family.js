const express = require('express');
const router = express.Router();
const {
  Parent, Student, Subject, Mark, Attendance, Registration,
  FamilyMessage, FamilyThread, FamilyReport, FamilyAttentionReport, Admin
} = require('../models');
const { requireParent, requireStudent, requireAdmin, isTeacher, isRegistrar } = require('../middleware/auth');
const { makeUploader } = require('../utils/upload');
const { VOICE_MB, describeUploadError } = require('../utils/uploadLimits');
const { logAudit } = require('../services/audit');
const { deleteRejectedRegistrationAccounts } = require('../services/registrationAccounts');
const { generateForSchool } = require('../services/familyAttention');
const { passMarkFor } = require('../services/passMark');
const { getCurrentAcademicYear } = require('../services/academicYear');

const { upload: voiceUpload } = makeUploader('family', ['.mp3', '.aac', '.wav', '.ogg', '.webm', '.m4a'], VOICE_MB);

// ---------- Access rules (communication matrix) ----------
// Parent -> own linked child(ren). Student -> own family thread only.
// Teachers/directors/registrars -> any family thread (parent<->teacher,
// student<->teacher, teacher<->teacher). Student<->student is impossible
// because each thread only contains one student's family.
function tryResolveAccess(req) {
  if (req.session.portal === 'parent') {
    return { ok: true, studentIds: (req.parent.studentIds || []), isStaff: false };
  }
  if (req.session.portal === 'student') {
    return { ok: true, studentIds: [req.session.student_id], isStaff: false };
  }
  if (req.session.portal === 'admin') {
    return { ok: true, studentIds: null, isStaff: true };
  }
  return { ok: false, studentIds: [], isStaff: false };
}

function guardThread(req, res, next) {
  const access = tryResolveAccess(req);
  if (!access.ok) return res.status(403).json({ error: 'Forbidden' });
  const { studentId } = req.params;
  if (!studentId) return res.status(400).json({ error: 'Student required.' });
  if (!access.isStaff && !access.studentIds.some(s => s === studentId)) {
    return res.status(403).json({ error: 'Forbidden.' });
  }
  next();
}

async function studentDashboardQuiet(schoolId, student) {
  try {
    const passMark = await passMarkFor(schoolId, student.grade);
    const subjectFilter = { schoolId, gradeLevel: student.grade };
    if (student.grade > 10 && student.stream) subjectFilter.stream = student.stream;
    const subjects = await Subject.find(subjectFilter);
    const marks = await Mark.find({ schoolId, studentId: student.studentId });

    const rows = subjects.map(subj => {
      const s1 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 1);
      const s2 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 2);
      const v1 = s1 ? s1.score : null;
      const v2 = s2 ? s2.score : null;
      let evaluated = null;
      if (v1 !== null && v2 !== null) evaluated = (v1 + v2) / 2;
      else if (v1 !== null) evaluated = v1;
      else if (v2 !== null) evaluated = v2;
      return { name: subj.name, sem1: v1, sem2: v2, evaluated, isEes: subj.isEes };
    });
    const recorded = rows.filter(r => r.evaluated !== null);
    const overallAvg = recorded.length ? Math.round(recorded.reduce((a, r) => a + r.evaluated, 0) / recorded.length * 100) / 100 : null;
    const ees = rows.filter(r => r.isEes);
    const eesAvg = ees.length && ees.every(r => r.evaluated !== null)
      ? Math.round(ees.reduce((a, r) => a + r.evaluated, 0) / ees.length * 100) / 100 : null;
    const evaluationAvg = (student.grade >= 11 && ees.length > 0) ? eesAvg : overallAvg;
    const attDocs = await Attendance.find({ schoolId, studentId: student.studentId }).sort({ date: -1 }).limit(120);
    const attended = attDocs.filter(a => a.status !== 'absent').length;
    const attendanceRate = attDocs.length ? Math.round(attended / attDocs.length * 100) : null;
    return {
      student,
      rows,
      passMark,
      overallAvg,
      eesAvg,
      evaluationAvg,
      status: evaluationAvg != null ? (evaluationAvg >= passMark ? 'Passed' : 'Failed') : 'N/A',
      attendanceRate
    };
  } catch  {
    return { student, rows: [], evaluationAvg: null, status: 'N/A', attendanceRate: null };
  }
}

// ---------- Parent dashboard ----------
router.get('/children', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: studentIds } })
      .select('-passwordHash -resetToken -resetTokenExpiry');
    const out = [];
    for (const s of students) {
      out.push(await studentDashboardQuiet(req.session.school_id, s));
    }
    const reports = await FamilyReport.find({ schoolId: req.session.school_id, studentId: { $in: studentIds }, status: 'ready' }).sort({ createdAt: -1 });

    // A guardian whose application was rejected has no linked child yet, but
    // still needs to read the decision before choosing to remove both accounts.
    let rejection = null;
    // Likewise, until the registrar approves the application there is no
    // Student row yet. Tell the family the application is safely in the queue
    // instead of showing an unexplained empty portal.
    let pending = null;
    if (req.parent.registrationId) {
      const reg = await Registration.findOne({
        _id: req.parent.registrationId,
        schoolId: req.session.school_id,
        status: { $in: ['pending', 'under_review', 'additional_info_required'] },
        accountsDeletedAt: null
      }).select('status applicationNumber submittedAt studentInfo.fullName grade section academicYear admissionsMessageToApplicant outstandingRequirements');

      if (reg) {
        pending = {
          status: reg.status,
          applicationNumber: reg.applicationNumber || '',
          submittedAt: reg.submittedAt || null,
          studentName: (reg.studentInfo && reg.studentInfo.fullName) || '',
          grade: reg.grade || null,
          section: reg.section || '',
          academicYear: reg.academicYear || '',
          message: reg.admissionsMessageToApplicant || '',
          outstandingRequirements: reg.outstandingRequirements || []
        };
      }
    }
    if (req.parent.registrationId) {
      const reg = await Registration.findOne({
        _id: req.parent.registrationId,
        schoolId: req.session.school_id,
        status: 'rejected',
        accountsDeletedAt: null
      }).select('rejectionReason reviewedAt applicationNumber studentInfo.fullName');
      if (reg) {
        rejection = {
          reason: reg.rejectionReason || 'Registration rejected by the school.',
          reviewedAt: reg.reviewedAt || null,
          applicationNumber: reg.applicationNumber || '',
          studentName: (reg.studentInfo && reg.studentInfo.fullName) || ''
        };
      }
    }

    res.json({ children: out, reports, rejection, pending });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// The guardian acknowledges the rejection notice from the Family Portal. This
// removes both the guardian account and the applicant credentials for this
// registration; the registration record keeps the reason for the school.
router.post('/acknowledge-rejection', requireParent, async (req, res) => {
  try {
    if (!req.parent.registrationId) {
      return res.status(404).json({ error: 'No rejected registration is linked to this account.' });
    }
    const reg = await Registration.findOne({
      _id: req.parent.registrationId,
      schoolId: req.session.school_id,
      status: 'rejected'
    });
    if (!reg) return res.status(404).json({ error: 'No rejected registration is linked to this account.' });

    const parentId = String(req.parent._id);
    const result = await deleteRejectedRegistrationAccounts(reg, 'parent');
    await logAudit({
      schoolId: reg.schoolId, actorType: 'parent', actorId: parentId,
      action: 'registration_accounts_deleted', targetType: 'registration', targetId: String(reg._id),
      details: { deletedBy: 'parent', parentsDeleted: result.parentsDeleted }
    }).catch(() => {});
    res.json({ ok: true, alreadyDeleted: result.alreadyDeleted });
  } catch (err) {
    console.error('[family.js] acknowledge rejection', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});

// ---------- Family reports ----------
router.get('/reports', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const reports = await FamilyReport.find({ schoolId: req.session.school_id, studentId: { $in: studentIds } }).sort({ createdAt: -1 });
    res.json({ reports });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/reports/:studentId', requireParent, async (req, res) => {
  try {
    const access = tryResolveAccess(req);
    if (!access.studentIds.includes(req.params.studentId)) return res.status(403).json({ error: 'Forbidden.' });
    const reports = await FamilyReport.find({ schoolId: req.session.school_id, studentId: req.params.studentId }).sort({ createdAt: -1 });
    res.json({ reports });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Automatic family attention reports ----------
// System-generated flags (frequent absence, low marks, grade decline,
// unacknowledged absence) that the family should see. Each report is created
// once per (student, semester, type) so repeat runs don't spam the family.

router.get('/attention-reports', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const reports = await FamilyAttentionReport.find({
      schoolId: req.session.school_id,
      studentId: { $in: studentIds }
    }).sort({ createdAt: -1 }).lean();
    const students = await Student.find({
      schoolId: req.session.school_id,
      studentId: { $in: studentIds }
    }).select('studentId firstName lastName grade section stream').lean();
    const sMap = {};
    students.forEach(s => { sMap[s.studentId] = s; });
    res.json({
      reports: reports.map(r => {
        const s = sMap[r.studentId];
        return {
          ...r,
          studentName: s ? `${s.firstName} ${s.lastName}` : r.studentId,
          grade: s ? s.grade : null,
          section: s ? s.section : ''
        };
      })
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/attention-reports/:id', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const report = await FamilyAttentionReport.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: { $in: studentIds }
    }).lean();
    if (!report) return res.status(404).json({ error: 'Report not found.' });
    const student = await Student.findOne({
      schoolId: req.session.school_id,
      studentId: report.studentId
    }).select('studentId firstName lastName grade section stream').lean();
    res.json({ report: { ...report, studentName: student ? `${student.firstName} ${student.lastName}` : report.studentId } });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/attention-reports/:id/acknowledge', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const report = await FamilyAttentionReport.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: { $in: studentIds }
    });
    if (!report) return res.status(404).json({ error: 'Report not found.' });
    report.status = 'acknowledged';
    report.acknowledgedBy = req.session.username;
    report.acknowledgedAt = new Date();
    await report.save();
    await logAudit({
      schoolId: req.session.school_id, actorType: 'parent', actorId: req.session.username,
      action: 'family_attention_acknowledge', targetType: 'familyAttentionReport', targetId: String(report._id),
      details: { studentId: report.studentId, type: report.type }
    });
    res.json({ ok: true, report });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Staff side: view and (re)generate attention reports ----------

router.get('/staff/attention-reports', requireAdmin, staffOnly, async (req, res) => {
  try {
    const reports = await FamilyAttentionReport.find({ schoolId: req.session.school_id })
      .sort({ createdAt: -1 }).limit(200).lean();
    const studentIds = [...new Set(reports.map(r => r.studentId))];
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: studentIds } })
      .select('studentId firstName lastName grade section stream').lean();
    const sMap = {};
    students.forEach(s => { sMap[s.studentId] = s; });
    res.json({
      reports: reports.map(r => {
        const s = sMap[r.studentId];
        return {
          ...r,
          studentName: s ? `${s.firstName} ${s.lastName}` : r.studentId,
          grade: s ? s.grade : null,
          section: s ? s.section : ''
        };
      })
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/staff/attention-reports/generate', requireAdmin, staffOnly, async (req, res) => {
  try {
    const currentYear = await getCurrentAcademicYear(req.session.school_id);
    const academicYear = req.body.academicYear || (currentYear ? currentYear.name : '');
    const semester = parseInt(req.body.semester || '1', 10);
    if (![1, 2].includes(semester)) return res.status(400).json({ error: 'Semester must be 1 or 2.' });
    const created = await generateForSchool(req.session.school_id, academicYear, semester);
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'family_attention_generate', targetType: 'familyAttentionReport', targetId: 'bulk',
      details: { academicYear, semester, count: created.length }
    });
    res.json({ ok: true, generated: created.length, reports: created });
  } catch (err) {
    console.error('[family.js] attention generate', err);
    res.status(500).json({ error: err.message || 'Failed to generate attention reports.' });
  }
});


// ---------- Messaging ----------
// GET /api/family/search — search message text in this parent's own family
// threads only. The same endpoint serves staff, who may search every thread.
router.get('/search', requireParent, async (req, res) => {
  const term = String(req.query.q || '').trim();
  if (term.length < 2) return res.json({ results: [], term });
  try {
    const studentIds = req.parent.studentIds || [];
    if (studentIds.length === 0) return res.json({ results: [], term });

    const rx = new RegExp(escapeRegExp(term), 'i');
    const matches = await FamilyMessage.find({
      schoolId: req.session.school_id,
      studentId: { $in: studentIds },
      isVoice: { $ne: true },
      content: rx
    }).sort({ createdAt: -1 }).limit(40);

    const students = await Student.find({
      schoolId: req.session.school_id, studentId: { $in: studentIds }
    }).select('studentId firstName lastName');
    const names = new Map(students.map(s => [s.studentId, `${s.firstName} ${s.lastName}`]));

    res.json({
      results: matches.map(m => ({
        _id: m._id,
        studentId: m.studentId,
        studentName: names.get(m.studentId) || m.studentId,
        senderName: m.senderName || m.senderType,
        senderType: m.senderType,
        content: m.content,
        snippet: familySnippet(m.content, term),
        createdAt: m.createdAt
      })),
      term
    });
  } catch (err) {
    console.error('[family.js] search', err);
    res.status(500).json({ error: 'Search failed' });
  }
});

function escapeRegExp(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function familySnippet(content, term) {
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  if (text.length <= 140) return text;
  const at = text.toLowerCase().indexOf(term.toLowerCase());
  if (at < 0) return `${text.slice(0, 140)}…`;
  const start = Math.max(0, at - 50);
  const end = Math.min(text.length, at + term.length + 80);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

// ---------- Family conversations (thread-based) ----------
// A family picks the school authority it wants to speak with; only that staff
// member sees the thread. The separate `child` thread is private to the family
// and their own child. Both are keyed by a thread id, never by student id, so
// two conversations about the same student cannot bleed into one another.
const mongoose = require('mongoose');

const FAMILY_STAFF_ROLES = [
  'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'
];
const FAMILY_MESSAGE_MAX = 4000;

function familyThreadJson(thread, extras = {}) {
  const last = thread.lastMessageAt
    ? {
      content: thread.lastContent || '',
      isVoice: !!thread.lastIsVoice,
      senderType: thread.lastSenderType || '',
      createdAt: thread.lastMessageAt
    }
    : null;
  return {
    _id: String(thread._id),
    threadId: String(thread._id),
    kind: thread.kind,
    studentId: thread.studentId,
    staffId: thread.staffId || '',
    staffName: thread.staffName || '',
    staffRole: thread.staffRole || '',
    last,
    ...extras
  };
}

async function familyStudentMap(schoolId, studentIds) {
  if (!studentIds.length) return new Map();
  const rows = await Student.find({ schoolId, studentId: { $in: studentIds } })
    .select('studentId firstName lastName grade section profileImage')
    .lean();
  return new Map(rows.map((row) => [row.studentId, row]));
}

function familyStudentExtras(student) {
  if (!student) return {};
  const fullName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.studentId;
  return {
    fullName,
    grade: student.grade,
    section: student.section || '',
    profileImage: student.profileImage || ''
  };
}

function familyThreadStudentExtras(thread, studentMap) {
  return familyStudentExtras(studentMap.get(thread.studentId));
}

async function findFamilyThread(req, threadId) {
  if (!mongoose.isValidObjectId(threadId)) return null;
  return FamilyThread.findOne({ _id: threadId, schoolId: req.session.school_id });
}

async function recordThreadMessage(thread, payload) {
  const message = await FamilyMessage.create({
    schoolId: thread.schoolId,
    studentId: thread.studentId,
    threadId: String(thread._id),
    ...payload
  });
  thread.lastMessageAt = message.createdAt;
  thread.lastContent = message.content || '';
  thread.lastSenderType = message.senderType;
  thread.lastIsVoice = !!message.isVoice;
  await thread.save();
  return message;
}

function familyWsPayload(thread, message, from) {
  return { type: 'family_message', threadId: String(thread._id), studentId: thread.studentId, message, from };
}

router.get('/chat/contacts', requireParent, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const studentIds = req.parent.studentIds || [];
    const [staff, children] = await Promise.all([
      Admin.find({ schoolId, isActive: { $ne: false }, role: { $in: FAMILY_STAFF_ROLES } })
        .select('fullName role department')
        .sort({ fullName: 1 })
        .lean(),
      Student.find({ schoolId, studentId: { $in: studentIds } })
        .select('studentId firstName lastName grade section profileImage')
        .lean()
    ]);
    res.json({
      staff: staff.map((member) => ({
        _id: String(member._id),
        fullName: member.fullName || '',
        role: member.role,
        department: member.department || ''
      })),
      children: children.map((child) => ({
        ...child,
        fullName: `${child.firstName || ''} ${child.lastName || ''}`.trim()
      }))
    });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/chat/threads', requireParent, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const body = req.body || {};
    const kind = body.kind === 'child' ? 'child' : body.kind === 'staff' ? 'staff' : '';
    const studentId = String(body.studentId || '');
    const linked = req.parent.studentIds || [];
    if (!kind) return res.status(400).json({ error: 'Choose a conversation type.' });
    if (!studentId || !linked.includes(studentId)) {
      return res.status(403).json({ error: 'You can only open a conversation about your own child.' });
    }

    let thread;
    if (kind === 'child') {
      thread = await FamilyThread.findOne({ schoolId, kind, studentId });
      if (!thread) thread = await FamilyThread.create({ schoolId, kind, studentId });
    } else {
      const staffId = String(body.staffId || '');
      if (!mongoose.isValidObjectId(staffId)) return res.status(404).json({ error: 'Staff member not found.' });
      const staff = await Admin.findOne({
        _id: staffId, schoolId, isActive: { $ne: false }, role: { $in: FAMILY_STAFF_ROLES }
      }).select('fullName role').lean();
      if (!staff) return res.status(404).json({ error: 'Staff member not found.' });
      thread = await FamilyThread.findOne({ schoolId, kind, studentId, staffId });
      if (!thread) {
        thread = await FamilyThread.create({
          schoolId, kind, studentId, staffId,
          staffName: staff.fullName || '', staffRole: staff.role || ''
        });
      }
    }
    const studentMap = await familyStudentMap(schoolId, [studentId]);
    res.json({ thread: familyThreadJson(thread, familyThreadStudentExtras(thread, studentMap)) });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/chat/threads', requireParent, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const studentIds = req.parent.studentIds || [];
    const threads = await FamilyThread.find({ schoolId, studentId: { $in: studentIds } })
      .sort({ lastMessageAt: -1, createdAt: -1 });
    const studentMap = await familyStudentMap(schoolId, studentIds);
    res.json({
      threads: threads.map((thread) => familyThreadJson(thread, familyThreadStudentExtras(thread, studentMap)))
    });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/chat/messages/:threadId', requireParent, async (req, res) => {
  try {
    const thread = await findFamilyThread(req, req.params.threadId);
    if (!thread || !(req.parent.studentIds || []).includes(thread.studentId)) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    const messages = await FamilyMessage.find({
      schoolId: req.session.school_id, threadId: String(thread._id)
    }).sort({ createdAt: 1 }).limit(200);
    await FamilyMessage.updateMany(
      { schoolId: req.session.school_id, threadId: String(thread._id), senderType: { $ne: 'parent' } },
      { $addToSet: { readBy: `parent:${req.session.username}` } }
    );
    const studentMap = await familyStudentMap(req.session.school_id, [thread.studentId]);
    res.json({ thread: familyThreadJson(thread, familyThreadStudentExtras(thread, studentMap)), messages });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/chat/messages/:threadId', requireParent, async (req, res) => {
  try {
    const thread = await findFamilyThread(req, req.params.threadId);
    if (!thread || !(req.parent.studentIds || []).includes(thread.studentId)) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Message is required.' });
    if (content.length > FAMILY_MESSAGE_MAX) {
      return res.status(400).json({ error: 'That message is too long.' });
    }
    const message = await recordThreadMessage(thread, {
      senderType: 'parent',
      senderId: req.session.username,
      senderName: req.parent.fullName || req.session.username,
      content
    });
    const { notifyAdmins, notifyStudents } = require('../ws');
    const payload = familyWsPayload(thread, message, 'parent');
    if (thread.kind === 'staff') notifyAdmins(req.session.school_id, payload, thread.staffId);
    else notifyStudents(req.session.school_id, payload, thread.studentId);
    res.json({ message });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Student: the private family thread with their guardian(s).
router.get('/student/chat', requireStudent, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const studentId = req.session.student_id;
    const thread = await FamilyThread.findOne({ schoolId, kind: 'child', studentId })
      .sort({ createdAt: -1 });
    if (!thread) return res.json({ thread: null, messages: [] });
    const messages = await FamilyMessage.find({ schoolId, threadId: String(thread._id) })
      .sort({ createdAt: 1 }).limit(200);
    await FamilyMessage.updateMany(
      { schoolId, threadId: String(thread._id), senderType: { $ne: 'student' } },
      { $addToSet: { readBy: `student:${studentId}` } }
    );
    res.json({ thread: familyThreadJson(thread), messages });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/student/chat/messages', requireStudent, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const studentId = req.session.student_id;
    const thread = await FamilyThread.findOne({ schoolId, kind: 'child', studentId })
      .sort({ createdAt: -1 });
    if (!thread) return res.status(404).json({ error: 'Start the family conversation from your family portal.' });
    const content = String(req.body?.content || '').trim();
    if (!content) return res.status(400).json({ error: 'Message is required.' });
    if (content.length > FAMILY_MESSAGE_MAX) {
      return res.status(400).json({ error: 'That message is too long.' });
    }
    const message = await recordThreadMessage(thread, {
      senderType: 'student',
      senderId: studentId,
      senderName: `${req.session.full_name || ''}`.trim() || studentId,
      content
    });
    const { notifyParents } = require('../ws');
    const parents = await Parent.find({ schoolId, studentIds: studentId }).select('username').lean();
    const payload = familyWsPayload(thread, message, 'student');
    parents.forEach((parent) => notifyParents(schoolId, payload, parent.username));
    res.json({ message });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/student/chat/voice', requireStudent, voiceUpload.single('audio'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Audio file required.' });
    const schoolId = req.session.school_id;
    const studentId = req.session.student_id;
    const thread = await FamilyThread.findOne({ schoolId, kind: 'child', studentId })
      .sort({ createdAt: -1 });
    if (!thread) return res.status(404).json({ error: 'Start the family conversation from your family portal.' });
    const message = await recordThreadMessage(thread, {
      senderType: 'student',
      senderId: studentId,
      senderName: `${req.session.full_name || ''}`.trim() || studentId,
      content: '',
      isVoice: true,
      filePath: '/uploads/family/' + req.file.filename,
      fileName: req.file.originalname,
      durationSeconds: parseInt(req.body.durationSeconds || 0, 10) || 0
    });
    const { notifyParents } = require('../ws');
    const parents = await Parent.find({ schoolId, studentIds: studentId }).select('username').lean();
    const payload = familyWsPayload(thread, message, 'student');
    parents.forEach((parent) => notifyParents(schoolId, payload, parent.username));
    res.json({ message });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/threads', requireParent, async (req, res) => {
  try {
    const studentIds = req.parent.studentIds || [];
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: studentIds } });
    const out = [];
    for (const s of students) {
      const last = await FamilyMessage.findOne({ schoolId: req.session.school_id, studentId: s.studentId }).sort({ createdAt: -1 });
      const unread = await FamilyMessage.countDocuments({
        schoolId: req.session.school_id, studentId: s.studentId,
        senderType: { $ne: 'parent' }, readBy: { $nin: [`parent:${req.session.username}`] }
      });
      out.push({ studentId: s.studentId, fullName: `${s.firstName} ${s.lastName}`, grade: s.grade, section: s.section, last, unread });
    }
    res.json({ threads: out });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/messages/:studentId', requireParent, guardThread, async (req, res) => {
  try {
    const messages = await FamilyMessage.find({ schoolId: req.session.school_id, studentId: req.params.studentId }).sort({ createdAt: 1 }).limit(200);
    await FamilyMessage.updateMany(
      { schoolId: req.session.school_id, studentId: req.params.studentId, senderType: { $ne: 'parent' } },
      { $addToSet: { readBy: `parent:${req.session.username}` } }
    );
    res.json({ messages });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/messages/:studentId', requireParent, guardThread, async (req, res) => {
  try {
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Message is required.' });
    const senderName = req.parent.fullName || req.session.username;
    const message = await FamilyMessage.create({
      schoolId: req.session.school_id,
      studentId: req.params.studentId,
      senderType: 'parent',
      senderId: req.session.username,
      senderName,
      content: content.trim()
    });
    const { notifyAdmins } = require('../ws');
    notifyAdmins(req.session.school_id, {
      type: 'family_message', studentId: req.params.studentId, message,
      from: 'parent', senderName
    });
    res.json({ message });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/voice/:studentId', requireParent, guardThread, voiceUpload.single('audio'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Audio file required.' });
    const durationSeconds = parseInt(req.body.durationSeconds || 0, 10) || 0;
    const message = await FamilyMessage.create({
      schoolId: req.session.school_id,
      studentId: req.params.studentId,
      senderType: 'parent',
      senderId: req.session.username,
      senderName: req.parent.fullName || req.session.username,
      content: '',
      isVoice: true,
      filePath: '/uploads/family/' + req.file.filename,
      fileName: req.file.originalname,
      durationSeconds
    });
    const { notifyAdmins } = require('../ws');
    notifyAdmins(req.session.school_id, { type: 'family_message', studentId: req.params.studentId, message, from: 'parent' });
    res.json({ message });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Admin / teacher side of the family portal ----------
// Teaching staff and the admissions office both have a Family Portal entry in
// their own workspace, so both may read threads and attention reports. The
// cafeteria manager has no family-facing duties and stays out.
function staffOnly(req, res, next) {
  if (!isTeacher(req.session) && !isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Forbidden. Staff access required.' });
  }
  next();
}

// Family conversations assigned to this staff member, plus the legacy
// one-thread-per-student inbox used by the Family Portal overview. New threads
// carry a `threadId`; legacy rows do not, so the older page keeps working.
router.get('/staff/threads', requireAdmin, staffOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [assigned, messages] = await Promise.all([
      FamilyThread.find({ schoolId, kind: 'staff', staffId: String(req.session.admin_id) })
        .sort({ lastMessageAt: -1, createdAt: -1 }),
      FamilyMessage.find({ schoolId }).sort({ createdAt: -1 }).limit(500)
    ]);
    const studentIds = [...new Set([
      ...messages.map((m) => m.studentId),
      ...assigned.map((thread) => thread.studentId)
    ])];
    const students = await Student.find({ schoolId, studentId: { $in: studentIds } })
      .select('firstName lastName studentId grade section profileImage')
      .lean();
    const sMap = new Map(students.map((s) => [s.studentId, s]));

    const unreadDocs = await FamilyMessage.find({
      schoolId, senderType: 'parent', readBy: { $nin: [`admin:${req.session.admin_id}`] }
    }).select('studentId').lean();
    const unreadByStudent = {};
    unreadDocs.forEach((u) => { unreadByStudent[u.studentId] = (unreadByStudent[u.studentId] || 0) + 1; });

    const assignedThreads = await Promise.all(assigned.map(async (thread) => {
      const unread = await FamilyMessage.countDocuments({
        schoolId,
        threadId: String(thread._id),
        senderType: { $ne: 'admin' },
        readBy: { $nin: [`admin:${req.session.admin_id}`] }
      });
      return familyThreadJson(thread, {
        ...familyStudentExtras(sMap.get(thread.studentId)),
        unread
      });
    }));

    const legacyStudentIds = [...new Set(messages.map((m) => m.studentId))]
      .filter((sid) => !assigned.some((thread) => thread.studentId === sid));
    const legacy = legacyStudentIds.map((sid) => ({
      studentId: sid,
      ...familyStudentExtras(sMap.get(sid)),
      last: messages.find((m) => m.studentId === sid) || null,
      unread: unreadByStudent[sid] || 0
    }));

    res.json({ threads: [...assignedThreads, ...legacy] });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/staff/messages/:id', requireAdmin, staffOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const thread = mongoose.isValidObjectId(req.params.id)
      ? await FamilyThread.findOne({ _id: req.params.id, schoolId, kind: 'staff' })
      : null;
    if (thread) {
      if (thread.staffId !== String(req.session.admin_id)) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      const messages = await FamilyMessage.find({ schoolId, threadId: String(thread._id) })
        .sort({ createdAt: 1 }).limit(200);
      await FamilyMessage.updateMany(
        { schoolId, threadId: String(thread._id), senderType: { $ne: 'admin' } },
        { $addToSet: { readBy: `admin:${req.session.admin_id}` } }
      );
      const studentMap = await familyStudentMap(schoolId, [thread.studentId]);
      return res.json({
        thread: familyThreadJson(thread, familyThreadStudentExtras(thread, studentMap)),
        messages
      });
    }

    // Legacy student-id conversation (Family Portal overview).
    const student = await Student.findOne({ schoolId, studentId: req.params.id });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const messages = await FamilyMessage.find({ schoolId, studentId: req.params.id })
      .sort({ createdAt: 1 }).limit(200);
    await FamilyMessage.updateMany(
      { schoolId, studentId: req.params.id, senderType: 'parent' },
      { $addToSet: { readBy: `admin:${req.session.admin_id}` } }
    );
    res.json({ student, messages });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/staff/messages/:id', requireAdmin, staffOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Message is required.' });
    const senderName = req.session.full_name || 'School';
    const thread = mongoose.isValidObjectId(req.params.id)
      ? await FamilyThread.findOne({ _id: req.params.id, schoolId, kind: 'staff' })
      : null;
    if (thread) {
      if (thread.staffId !== String(req.session.admin_id)) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      const message = await recordThreadMessage(thread, {
        senderType: 'admin',
        senderId: String(req.session.admin_id),
        senderName,
        content: content.trim()
      });
      const { notifyParents } = require('../ws');
      const parents = await Parent.find({ schoolId, studentIds: thread.studentId }).select('username').lean();
      const payload = familyWsPayload(thread, message, 'staff');
      parents.forEach((parent) => notifyParents(schoolId, payload, parent.username));
      return res.json({ message });
    }

    const message = await FamilyMessage.create({
      schoolId,
      studentId: req.params.id,
      senderType: 'admin',
      senderId: String(req.session.admin_id),
      senderName,
      content: content.trim()
    });
    // Notify the student (their own thread) and all linked parents.
    const { notifyStudents, notifyParents } = require('../ws');
    notifyStudents(schoolId, { type: 'family_message', studentId: req.params.id, message, from: 'staff' }, req.params.id);
    const parents = await Parent.find({ schoolId, studentIds: req.params.id });
    parents.forEach(p => notifyParents(schoolId, { type: 'family_message', studentId: req.params.id, message, from: 'staff' }, p.username));
    res.json({ message });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/staff/voice/:id', requireAdmin, staffOnly, voiceUpload.single('audio'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Audio file required.' });
    const durationSeconds = parseInt(req.body.durationSeconds || 0, 10) || 0;
    const schoolId = req.session.school_id;
    const thread = mongoose.isValidObjectId(req.params.id)
      ? await FamilyThread.findOne({ _id: req.params.id, schoolId, kind: 'staff' })
      : null;
    if (thread) {
      if (thread.staffId !== String(req.session.admin_id)) {
        return res.status(404).json({ error: 'Conversation not found.' });
      }
      const message = await recordThreadMessage(thread, {
        senderType: 'admin',
        senderId: String(req.session.admin_id),
        senderName: req.session.full_name || 'School',
        content: '',
        isVoice: true,
        filePath: '/uploads/family/' + req.file.filename,
        fileName: req.file.originalname,
        durationSeconds
      });
      const { notifyParents } = require('../ws');
      const parents = await Parent.find({ schoolId, studentIds: thread.studentId }).select('username').lean();
      const payload = familyWsPayload(thread, message, 'staff');
      parents.forEach((parent) => notifyParents(schoolId, payload, parent.username));
      return res.json({ message });
    }

    const message = await FamilyMessage.create({
      schoolId,
      studentId: req.params.id,
      senderType: 'admin',
      senderId: String(req.session.admin_id),
      senderName: req.session.full_name || 'School',
      content: '',
      isVoice: true,
      filePath: '/uploads/family/' + req.file.filename,
      fileName: req.file.originalname,
      durationSeconds
    });
    res.json({ message });
  } catch (err) {
    console.error('[family.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Student: view own family thread and leave messages for teachers/parents.
router.get('/student/messages', requireStudent, async (req, res) => {
  try {
    const messages = await FamilyMessage.find({ schoolId: req.session.school_id, studentId: req.session.student_id }).sort({ createdAt: 1 }).limit(200);
    await FamilyMessage.updateMany(
      { schoolId: req.session.school_id, studentId: req.session.student_id, senderType: { $ne: 'student' } },
      { $addToSet: { readBy: `student:${req.session.student_id}` } }
    );
    res.json({ messages });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/student/messages', requireStudent, async (req, res) => {
  try {
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: 'Message is required.' });
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.session.student_id });
    const message = await FamilyMessage.create({
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      senderType: 'student',
      senderId: req.session.student_id,
      senderName: student ? `${student.firstName} ${student.lastName}` : req.session.student_id,
      content: content.trim()
    });
    const { notifyAdmins, notifyParents } = require('../ws');
    notifyAdmins(req.session.school_id, { type: 'family_message', studentId: req.session.student_id, message, from: 'student' });
    const parents = await Parent.find({ schoolId: req.session.school_id, studentIds: req.session.student_id });
    parents.forEach(p => notifyParents(req.session.school_id, { type: 'family_message', studentId: req.session.student_id, message, from: 'student' }, p.username));
    res.json({ message });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- AI family reports (admin generates) ----------
router.post('/staff/report/:studentId/:semester', requireAdmin, staffOnly, async (req, res) => {
  try {
    const { studentId, semester } = req.params;
    const sem = parseInt(semester, 10);
    if (![1, 2].includes(sem)) return res.status(400).json({ error: 'Invalid semester.' });
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const currentYear = await getCurrentAcademicYear(req.session.school_id);
    const academicYear = req.query.year || student.academicYear || (currentYear ? currentYear.name : '');

    let report = await FamilyReport.findOne({ schoolId: req.session.school_id, studentId, semester: sem, academicYear });
    if (report && report.status === 'generating') {
      return res.json({ report, started: true });
    }
    if (!report) {
      report = await FamilyReport.create({ schoolId: req.session.school_id, studentId, semester: sem, academicYear, status: 'generating' });
    } else {
      report.status = 'generating';
      report.html = '';
      report.error = '';
      await report.save();
    }

    res.json({ report, started: true });
    (async () => {
      try {
        const data = await studentDashboardQuiet(req.session.school_id, student);
        const semRows = data.rows
          .map(r => ({ name: r.name, score: sem === 1 ? r.sem1 : r.sem2 }))
          .filter(r => r.score != null);
        const otherSem = sem === 1 ? 2 : 1;
        const otherAvg = (() => {
          const vals = data.rows.map(r => otherSem === 1 ? r.sem1 : r.sem2).filter(v => v != null);
          return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
        })();
        let trend = 'New student / no previous semester data';
        if (otherAvg != null && data.overallAvg != null) {
          const d = Math.round((data.overallAvg - otherAvg) * 100) / 100;
          trend = d > 0 ? `improved by ${d} points vs previous semester` : d < 0 ? `declined by ${Math.abs(d)} points vs previous semester` : 'stable vs previous semester';
          if (d < 0 && sem === 2) trend += '. The system detected a decline in performance.';
        }
        const { generateFamilyReport, getUserPreferredModel } = require('../services/ai');
        const model = (await getUserPreferredModel(req.session)) || undefined;
        const html = await generateFamilyReport({
          studentName: `${student.firstName} ${student.lastName}`,
          semester: sem,
          academicYear,
          subjects: semRows,
          average: data.overallAvg,
          passMark: data.passMark,
          attendanceRate: data.attendanceRate,
          trend,
          model
        });
        if (!html) throw new Error('AI could not generate the report (BnexusAI offline).');
        report.status = 'ready';
        report.html = html;
        await report.save();
      } catch (e) {
        report.status = 'failed';
        report.error = e.message || 'Generation failed';
        await report.save();
      }
    })();

    await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'family_report_generate', targetType: 'report', targetId: String(report._id), details: { studentId, semester: sem } });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/staff/reports', requireAdmin, staffOnly, async (req, res) => {
  try {
    const reports = await FamilyReport.find({ schoolId: req.session.school_id }).sort({ createdAt: -1 }).limit(100);
    const studentIds = [...new Set(reports.map(r => r.studentId))];
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: studentIds } }).select('firstName lastName studentId grade section');
    const sMap = {};
    students.forEach(s => sMap[s.studentId] = s);
    res.json({ reports: reports.map(r => ({ ...r.toObject(), studentName: sMap[r.studentId] ? `${sMap[r.studentId].firstName} ${sMap[r.studentId].lastName}` : r.studentId })) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Voice notes are rejected by multer before the route body runs, so without this
  // an oversized recording produced a bare 500 rather than a size complaint.
router.use((err, req, res, next) => {
  const uploadError = describeUploadError(err, VOICE_MB);
  if (!uploadError) return next(err);
  res.status(413).json({ error: uploadError });
});

module.exports = router;