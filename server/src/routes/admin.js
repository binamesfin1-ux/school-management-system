const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  School, Admin, Student, Parent, Subject, TeacherAssignment, Mark, PassRule,
  Exam, ExamQuestion, ExamSession, ExamAnswer, QuestionBank, StudentWarning, StaffWarning, BehaviorEvent,
  Report, Message, Notification, LearningResource, AuditLog,
  StudentVerification, SchoolPaymentSettings, Registration, Payment, StaffCategory,
  Attendance, AbsenceRequest, TransferRequest, ReportCardPrintRequest,
  Class, Department, HomeroomAssignment, PracticeQuizAssignment, ExamSchedule,
  PlatformAnnouncement, SchoolAISetting
} = require('../models');
const { requireAdmin, requirePermission, requireDirector, isDirector, isRegistrar, isAcademic, isHomeroomTeacher, isSubjectTeacher } = require('../middleware/auth');
const { canManageExam } = require('../middleware/examAuthor');
const { PERMISSIONS } = require('../auth/permissions');
const {
  catalogueForClient, capabilityFor, isRestrictedPermission,
  CATEGORY_ICONS, CATEGORY_COLORS
} = require('../auth/permissionCatalog');
const { generateVerificationToken } = require('../utils/tokens');
const { sendWelcomeWithCredentials } = require('../utils/mailer');
const { generateStudentId, generateUniqueUsername, splitName } = require('../utils/accountIds');
const { makeUploader } = require('../utils/upload');
const { extractFromText } = require('../services/receiptExtractor');
const { DOC_MB, PHOTO_MB, describeUploadError } = require('../utils/uploadLimits');
const { logAudit } = require('../services/audit');
const { staffWorkspaceBase } = require('../utils/staffWorkspace');
const { loadTeacherOverview } = require('../services/teacherOverview');
const { DEFAULT_PASS_RULES, passMarkFor } = require('../services/passMark');
const { settingsFromInput: lockdownSettingsFromInput } = require('../services/examLockdown');
const {
  PROVIDER_IDS, DEFAULT_OLLAMA_MODEL, providerMeta, publicProviderCatalog,
  encryptSecret, decryptSecret, last4, getSchoolAISetting, invalidateSchoolSetting,
  resolveAIProvider, platformProvider, testProvider
} = require('../services/aiProviders');
const {
  getCurrentAcademicYear, getRegistrationAcademicYear, registrationClosedMessage, ensureStudentEnrollment
} = require('../services/academicYear');
const {
  ACTOR_TYPE_LABELS, CATEGORY_LABELS, ROLE_LABELS, STAFF_ACTOR_TYPES,
  categoryCondition, classificationCondition, describeAction,
  readCondition, deniedCondition, changeCondition, searchActionNames,
  searchActorTypes, searchTargetTypes, serializeAuditEntry
} = require('../services/auditCenter');
const exportCenter = require('../services/exportCenter');
const { buildXlsx } = require('../utils/xlsx');
const { uploadFields } = require('../utils/learningUpload');
const { resourceQuery } = require('../utils/resourceFilter');
const { notifyUser, notifyMany, notifyStudentAccounts, notifyRoles } = require('../services/notify');
const { syncExamMark, resyncForExam, autoMarkStatus, setManualMark } = require('../services/markScore');
const { loadPreviousMarks, publishMarkChanges } = require('../services/markNotifications');
const { applySchedule, applyScheduleBulk, computeItemAnalytics, MIN_SUBMISSIONS_FOR_ANALYTICS } = require('../services/examSchedule');
const { archiveExamToBankSafe } = require('../services/examArchive');
const { serializeProctorEvent, PROCTOR_EVENT_TYPES } = require('../services/proctor');
const subjectCenter = require('../services/subjectCenter');

// Quote user-supplied text before it becomes a RegExp. Without this a search of
// `(a+)+$` compiles into a catastrophic-backtracking pattern and stalls the
// event loop; a stray `[` throws too.
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function ensureDirectorsOnly(req, res, next) {
  if (!isDirector(req.session)) return res.status(403).json({ error: 'Forbidden' });
  next();
}

// Owner notices a director may see: published, aimed at directors/staff (or
// everyone), scoped either globally or to this school, and not expired.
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

// The academic coordinator owns the curriculum: they are the only account that
// maintains the subject catalogue and pass rules. The director can read the
// results but not change the curriculum; teachers and the registrar are excluded.
function academicLeadershipOnly(req, res, next) {
  if (!isAcademic(req.session)) {
    return res.status(403).json({ error: 'Read-only. Only the academic coordinator can change the curriculum.' });
  }
  next();
}

// Reading pass rules is limited to the two accounts that own the curriculum:
// the academic coordinator (who sets them) and the director (who may review
// them). Teachers and the registrar have no business opening School Settings,
// so the read is gated to match the write.
function academicLeadershipView(req, res, next) {
  if (!isAcademic(req.session) && !isDirector(req.session)) {
    return res.status(403).json({ error: 'Forbidden' });
  }
  next();
}

// The registrar owns admissions, so they are the only staff account allowed to
// enroll a student or correct a name/ID/photo after enrollment. The academic
// coordinator may move a student between classes (grade/section/stream) but not
// correct the biographical record. The director is read-only on both.
function admissionsOnly(req, res, next) {
  if (!isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Read-only. Only the registrar can change student enrollment.' });
  }
  next();
}

// Same gate, but lets the academic coordinator in — they own the stream/section
// placement of students (item 7) even though they never touch admissions.
function placementEditorOnly(req, res, next) {
  if (!isRegistrar(req.session) && !isAcademic(req.session)) {
    return res.status(403).json({ error: 'Only the registrar or the academic coordinator can change a student\'s placement.' });
  }
  next();
}

// Roles a director may hand out from the staff screen. Academics and registrar
// are separate workspaces, so they must be creatable here alongside teachers.
//
// 'admin' (a second director) is deliberately absent: directors are created by
// the platform owner (POST /api/superadmin/director) or by the seed, so a school
// cannot grow a parallel leadership account from its own staff screen.
const CREATABLE_STAFF_ROLES = ['academics', 'homeroom_teacher', 'subject_teacher', 'registrar', 'cafeteria_manager'];
// The workflow: the director creates the school's academics and registrars;
// the academic coordinator registers teachers. An academic may therefore open
// the staff screens but only for these two roles — never to create leadership,
// never to change anyone's role, and never to touch a leadership account.
const TEACHER_ONLY_STAFF_ROLES = ['homeroom_teacher', 'subject_teacher'];

function staffManagementOnly(req, res, next) {
  if (isDirector(req.session) || isAcademic(req.session)) return next();
  res.status(403).json({ error: 'Forbidden' });
}

// Directors oversee but do not enter academic data themselves. They can view
// class lists and marks, but editing/entering marks is done by teachers and the
// academic coordinator.
function marksEditorOnly(req, res, next) {
  if (isDirector(req.session)) {
    return res.status(403).json({ error: 'Directors can view marks but cannot enter or edit them.' });
  }
  if (req.session.role === 'registrar') {
    return res.status(403).json({ error: 'The registrar does not enter or edit marks.' });
  }
  next();
}

// Who may author exams and exam questions: exactly two bodies. Teachers who
// have at least one subject assigned to them, and accounts flagged as a higher
// exam creator -- the district/regional account that prepares the shared paper
// the school's staff then fill with questions. Directors and the academic
// coordinator review exams but never write them; the director's multi-school
// paper is a separate flow (the exam gateway) with its own director-only guard.
function examAuthorOnly(req, res, next) {
  if (req.session.higherExamCreator === true) return next();
  const role = req.session.liveRole || req.session.role;
  if (role === 'homeroom_teacher' || role === 'subject_teacher') {
    return TeacherAssignment.countDocuments({
      schoolId: req.session.school_id,
      adminId: req.session.admin_id,
      assignmentType: 'subject'
    }).then((n) => {
      if (n > 0) return next();
      return res.status(403).json({
        error: 'You need at least one subject assigned to you before creating exams. Ask the academic coordinator to assign your subjects.'
      });
    }).catch(() => res.status(500).json({ error: 'Server error' }));
  }
  return res.status(403).json({ error: 'Only teachers with assigned subjects (or a higher exam creator) can create exams.' });
}

// Reading academic results (marks, class lists, exam papers, analytics) belongs
// to the academic coordinator and the teachers who teach them. Directors may
// read for oversight; the registrar has no academic duty and is excluded.
function academicDataOnly(req, res, next) {
  if (req.session.role === 'registrar') {
    return res.status(403).json({ error: 'The registrar does not have access to academic records.' });
  }
  next();
}

// Learning resources are the academic coordinator's and the teachers' to run:
// they upload, edit, delete and review student submissions. Per the module's
// access rule ("academics, students and teachers only") the director and the
// registrar are excluded here; students reach the library through the separate
// student routes in learning.js.
function learningStaffOnly(req, res, next) {
  if (isAcademic(req.session) || isHomeroomTeacher(req.session) || isSubjectTeacher(req.session)) {
    return next();
  }
  res.status(403).json({ error: 'Only the academic coordinator and teachers can manage learning resources.' });
}

// Never expose credentials or reset tokens to the client.
const SENSITIVE_EXCLUDE = '-passwordHash -resetToken -resetTokenExpiry';

// Mongoose documents still carry the password hash until a projection strips it.
// Creation/update/status responses return the saved account, so strip credentials
// from the copy that goes over the wire rather than trusting every call site to
// remember a projection.
function safeStaffAccount(admin) {
  const plain = admin && typeof admin.toObject === 'function'
    ? admin.toObject()
    : { ...admin };
  delete plain.passwordHash;
  delete plain.resetToken;
  delete plain.resetTokenExpiry;
  return plain;
}

// Initial login for every newly registered student. It is a uniform default the
// school can pass on by Student ID; students are forced to change it after first
// login and the value is never displayed to admins in the dashboard.
const STUDENT_DEFAULT_PASSWORD = process.env.STUDENT_DEFAULT_PASSWORD || 'student123';

const VALID_STREAMS = ['Social Science', 'Natural Science'];

// An exam's contribution to the final mark changed. Fire-and-forget: the exam
// update must not fail or block because a recompute is slow.
function examContributionsChanged(exam) {
  try {
    Promise.resolve(resyncForExam(exam)).catch(err =>
      console.error('[admin.js] exam mark resync failed', err)
    );
  } catch (err) {
    console.error('[admin.js] exam mark resync could not start', err);
  }
}

function validateStream(grade, stream) {
  if (Number(grade) > 10) {
    if (!stream) return 'A stream (Social Science or Natural Science) is required for grades above 10.';
    if (!VALID_STREAMS.includes(stream)) return 'Stream must be either Social Science or Natural Science.';
  }
  return null;
}

// Nested objects arrive as JSON *text* in a multipart body, so `typeof
// medicalInfo === 'object'` was never true and the health and previous-school
// details the registrar typed were silently dropped on every submission.
// Unparseable text degrades to null rather than failing the form.
function parseJsonField(value) {
  if (!value) return null;
  if (typeof value === 'object') return value;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

// The registrar's form and the wizard send the address and emergency contacts as
// JSON *text* inside a multipart body (the same shape that needed parseJsonField
// for medicalInfo/previousSchool). Normalise them into schema shape, dropping
// empty fields so a blank sub-form does not write a row of empty strings.
function parseAddressField(value) {
  let a = value;
  if (typeof value === 'string') {
    try { a = JSON.parse(value); } catch { return null; }
  }
  if (!a || typeof a !== 'object') return null;
  const out = {};
  for (const k of ['country', 'region', 'city', 'subCity', 'woreda', 'kebele', 'houseNumber', 'street', 'postal']) {
    const v = typeof a[k] === 'string' ? a[k].trim() : '';
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : null;
}

function parseEmergencyContactsField(value) {
  let list = value;
  if (typeof value === 'string') {
    try { list = JSON.parse(value); } catch { return null; }
  }
  if (!Array.isArray(list)) return null;
  const cleaned = list
    .filter((c) => c && typeof c === 'object')
    .map((c) => {
      const name = String(c.name || '').trim();
      if (!name) return null;
      return {
        name,
        relation: String(c.relation || '').trim(),
        phone: String(c.phone || '').trim(),
        altPhone: String(c.altPhone || '').trim(),
        email: String(c.email || '').trim(),
        address: String(c.address || '').trim(),
        isPrimary: !!c.isPrimary
      };
    })
    .filter(Boolean);
  return cleaned.length ? cleaned : null;
}

// ---------- Dashboard ----------
// The register and meal modules already treat the server's local calendar day as
// the school day; the dashboard uses the same rule so "today" means one thing.
function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function shortText(value, max = 180) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

// Everything the director's overview needs, in one school-scoped round trip.
// The teaching dashboard keeps the original response; this block is only built
// when the live database role is a director.
async function loadDirectorDashboard(req, { academicYear, subjects, marks, exams }) {
  const schoolId = req.session.school_id;
  const schoolObjectId = new mongoose.Types.ObjectId(schoolId);
  const directorId = String(req.session.admin_id || '');
  const today = localDateKey();

  const leaveFilter = {
    schoolId,
    staffRequesterId: { $ne: '' },
    status: 'pending_approval',
    approverRoles: 'admin',
    requestedById: { $ne: directorId }
  };
  const transferFilter = { sourceSchoolId: schoolId, status: 'pending' };
  const printFilter = { schoolId, status: 'pending', requesterId: { $ne: directorId } };

  const [
    school,
    enrolledStudents,
    suspendedStudents,
    atRiskStudents,
    activeStaff,
    attendanceRows,
    enrollmentRows,
    staffRoleRows,
    leaveCount,
    leaveItems,
    transferCount,
    transferItems,
    printCount,
    printItems,
    upcomingExams,
    activity
  ] = await Promise.all([
    School.findOne({ _id: schoolId }).select('name logo').lean(),
    Student.countDocuments({ schoolId, status: { $in: ['active', 'suspended'] } }),
    Student.countDocuments({
      schoolId,
      $or: [
        { status: 'suspended' },
        { status: 'active', isSuspended: true }
      ]
    }),
    Student.countDocuments({
      schoolId,
      status: 'active',
      riskLevel: { $in: ['High Risk', 'Critical'] }
    }),
    Admin.countDocuments({ schoolId, isActive: { $ne: false } }),
    Attendance.aggregate([
      { $match: { schoolId: schoolObjectId, date: today } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    Student.aggregate([
      { $match: { schoolId: schoolObjectId, status: { $in: ['active', 'suspended'] } } },
      { $group: { _id: '$grade', students: { $sum: 1 } } },
      { $sort: { _id: 1 } }
    ]),
    Admin.aggregate([
      { $match: { schoolId: schoolObjectId, isActive: { $ne: false } } },
      { $group: { _id: '$role', staff: { $sum: 1 } } },
      { $sort: { staff: -1, _id: 1 } }
    ]),
    AbsenceRequest.countDocuments(leaveFilter),
    AbsenceRequest.find(leaveFilter)
      .sort({ createdAt: -1 })
      .limit(4)
      .select('requestedByName requestedBy type fromDate toDate reason createdAt')
      .lean(),
    TransferRequest.countDocuments(transferFilter),
    TransferRequest.find(transferFilter)
      .sort({ createdAt: -1 })
      .limit(4)
      .select('studentName grade reason requestedByName createdAt destinationSchoolId')
      .populate('destinationSchoolId', 'name')
      .lean(),
    ReportCardPrintRequest.countDocuments(printFilter),
    ReportCardPrintRequest.find(printFilter)
      .sort({ createdAt: -1 })
      .limit(4)
      .select('requesterName requesterRole scope grade section reason createdAt')
      .lean(),
    Exam.find({
      schoolId,
      scheduledStart: { $gt: new Date() },
      status: { $ne: 'closed' }
    })
      .sort({ scheduledStart: 1 })
      .limit(4)
      .select('title gradeLevel scheduledStart status')
      .lean(),
    AuditLog.find({ schoolId }).sort({ createdAt: -1 }).limit(6).lean()
  ]);

  const attendance = {
    date: today,
    recorded: 0,
    present: 0,
    absent: 0,
    late: 0,
    excused: 0,
    leave: 0,
    rate: null
  };
  for (const row of attendanceRows) {
    const count = Number(row.count) || 0;
    if (row._id === 'granted_leave' || row._id === 'approved_absence') {
      attendance.leave += count;
    } else if (Object.prototype.hasOwnProperty.call(attendance, row._id)) {
      attendance[row._id] += count;
    }
    attendance.recorded += count;
  }
  attendance.rate = attendance.recorded
    ? Math.round(((attendance.present + attendance.late) / attendance.recorded) * 100)
    : null;

  const actorIds = [...new Set(activity
    .map((entry) => String(entry.actorId || ''))
    .filter((id) => mongoose.Types.ObjectId.isValid(id)))];
  const actors = actorIds.length
    ? await Admin.find({ _id: { $in: actorIds }, schoolId })
      .select('fullName username')
      .lean()
    : [];
  const actorNames = Object.fromEntries(
    actors.map((actor) => [String(actor._id), actor.fullName || actor.username || 'Staff'])
  );

  return {
    generatedAt: new Date().toISOString(),
    academicYear,
    // The same local calendar day used for today's register. Sending it keeps
    // the header correct even when the director opens the page from another
    // timezone; the client must not infer "today" from its own clock.
    schoolDay: today,
    school: {
      name: school?.name || '',
      logo: school?.logo || ''
    },
    metrics: {
      students: enrolledStudents,
      suspendedStudents,
      atRiskStudents,
      staff: activeStaff,
      subjects,
      marks,
      exams
    },
    attendance,
    enrollmentByGrade: enrollmentRows.map((row) => ({
      grade: row._id,
      students: row.students
    })),
    staffByRole: staffRoleRows.map((row) => ({
      role: row._id,
      staff: row.staff
    })),
    queues: {
      total: leaveCount + transferCount + printCount,
      leave: {
        count: leaveCount,
        items: leaveItems.map((item) => ({
          id: String(item._id),
          name: item.requestedByName || 'Staff member',
          role: item.requestedBy || '',
          type: item.type,
          fromDate: item.fromDate,
          toDate: item.toDate,
          reason: shortText(item.reason),
          createdAt: item.createdAt
        }))
      },
      transfers: {
        count: transferCount,
        items: transferItems.map((item) => ({
          id: String(item._id),
          studentName: item.studentName || 'Student',
          grade: item.grade ?? null,
          destinationName: item.destinationSchoolId?.name || '',
          requestedByName: item.requestedByName || '',
          reason: shortText(item.reason),
          createdAt: item.createdAt
        }))
      },
      printRequests: {
        count: printCount,
        items: printItems.map((item) => ({
          id: String(item._id),
          requesterName: item.requesterName || 'Staff member',
          requesterRole: item.requesterRole || '',
          scope: item.scope,
          grade: item.grade ?? null,
          section: item.section || '',
          reason: shortText(item.reason),
          createdAt: item.createdAt
        }))
      }
    },
    upcomingExams: upcomingExams.map((exam) => ({
      id: String(exam._id),
      title: exam.title,
      gradeLevel: exam.gradeLevel,
      scheduledStart: exam.scheduledStart,
      status: exam.status
    })),
    recentActivity: activity.map((entry) => ({
      id: String(entry._id),
      action: entry.action,
      actorName: actorNames[String(entry.actorId)] || entry.actorId || entry.actorType || 'System',
      actorType: entry.actorType || 'system',
      targetType: entry.targetType || '',
      createdAt: entry.createdAt
    }))
  };
}

router.get('/teacher-dashboard', requireAdmin, async (req, res) => {
  // A teaching account reads only its own classes, marks, queue and exams. The
  // school-wide /dashboard below is deliberately not reused here.
  if (!isHomeroomTeacher(req.session) && !isSubjectTeacher(req.session)) {
    return res.status(403).json({ error: 'This overview is for teaching staff.' });
  }
  try {
    const overview = await loadTeacherOverview(req.session);
    res.json(overview);
  } catch (err) {
    console.error('[admin.js] teacher dashboard', err);
    res.status(500).json({ error: 'Could not load your overview.' });
  }
});

router.get('/dashboard', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  try {
    const students = await Student.countDocuments({ schoolId: school_id });
    const subjects = await Subject.countDocuments({ schoolId: school_id });
    const marks = await Mark.countDocuments({ schoolId: school_id });
    const exams = await Exam.countDocuments({ schoolId: school_id });

    // The current academic year is authoritative, not the newest year string on
    // a student row. If no year is active the dashboard does not silently borrow
    // a historical label from whichever student sorted last.
    const currentYear = await getCurrentAcademicYear(school_id);
    const academicYear = currentYear ? currentYear.name : '';

    // The overview queries do not depend on the marks analysis, so run both at
    // once. A failure in the director-only block is logged and degrades to the
    // original dashboard rather than taking the whole page down.
    const directorPromise = isDirector(req.session)
      ? loadDirectorDashboard(req, { academicYear, subjects, marks, exams }).catch((directorError) => {
        console.error('[admin.js] director dashboard', directorError);
        return null;
      })
      : Promise.resolve(null);

    // ---------- School analysis (from recorded Marks) ----------
    let analysis = null;
    try {
      const markFilter = { schoolId: school_id };
      if (academicYear) markFilter.academicYear = academicYear;
      const markDocs = await Mark.find(markFilter).populate('subjectId').lean();
      const studentDocs = await Student.find({ schoolId: school_id }).lean();
      const sInfo = {};
      studentDocs.forEach(s => { sInfo[s.studentId] = s; });

      const highestMark = markDocs.length ? Math.max(...markDocs.map(m => m.score)) : null;

      // Per-student overall average (across their recorded marks)
      const agg = {};
      markDocs.forEach(m => {
        if (!agg[m.studentId]) agg[m.studentId] = { studentId: m.studentId, sum: 0, count: 0 };
        agg[m.studentId].sum += m.score;
        agg[m.studentId].count++;
      });
      const scored = Object.values(agg).map(a => {
        const s = sInfo[a.studentId] || {};
        return {
          studentId: a.studentId,
          name: `${s.firstName || ''} ${s.lastName || ''}`.trim() || a.studentId,
          grade: s.grade ?? null,
          section: s.section || '',
          avg: +(a.sum / a.count).toFixed(1)
        };
      });
      const rankByAvg = (arr) => arr.slice().sort((a, b) => b.avg - a.avg || a.name.localeCompare(b.name));

      const topSchool = rankByAvg(scored).slice(0, 10);

      // Top 10 per grade
      const gradesMap = {};
      scored.forEach(s => {
        if (s.grade == null) return;
        (gradesMap[s.grade] = gradesMap[s.grade] || []).push(s);
      });
      const topPerGrade = Object.keys(gradesMap)
        .map(Number).sort((a, b) => a - b)
        .map(g => ({ grade: g, students: rankByAvg(gradesMap[g]).slice(0, 10) }));

      // Top 3 per section (grade + section)
      const sectionMap = {};
      scored.forEach(s => {
        const key = `${s.grade}|${s.section || 'A'}`;
        (sectionMap[key] = sectionMap[key] || []).push(s);
      });
      const topPerSection = Object.keys(sectionMap)
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
        .map(k => {
          const [grade, section] = k.split('|');
          return { grade: Number(grade), section, students: rankByAvg(sectionMap[k]).slice(0, 3) };
        });

      // Per-subject averages (not split by section)
      const subMap = {};
      markDocs.forEach(m => {
        const sid = String(m.subjectId && m.subjectId._id);
        if (!subMap[sid]) subMap[sid] = { name: m.subjectId ? m.subjectId.name : 'No subject', sum: 0, count: 0 };
        subMap[sid].sum += m.score;
        subMap[sid].count++;
      });
      const subjectAverages = Object.values(subMap)
        .map(s => ({ name: s.name, average: +(s.sum / s.count).toFixed(1) }))
        .sort((a, b) => b.average - a.average || a.name.localeCompare(b.name));

      analysis = { highestMark, markCount: markDocs.length, topSchool, topPerGrade, topPerSection, subjectAverages, academicYear };
    } catch (e) {
      console.error('[admin.js] analysis', e);
      analysis = null;
    }

    const director = await directorPromise;
    const payload = { students, subjects, marks, exams, academicYear, role: req.session.role, analysis };
    if (director) payload.director = director;
    res.json(payload);
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Students ----------
// The one student roster. Everything the old Class List screen did lives here
// too (item 1): section/sex/stream/year filters plus the per-class average and
// rank metrics, so there is a single list to open from any workspace.
// Risk levels the roster groups as "needs attention". Watch is an early
// administrative signal, not a finding of academic failure; the UI keeps that
// distinction explicit and never invents a level the behaviour service did not
// write.
const ATTENTION_RISKS = ['Watch', 'High Risk', 'Critical'];

// The registrar workspace deliberately has no academic records. The roster is
// shared with that role, so averages and ranks are only computed for callers
// entitled to see marks. The list itself (identity, placement, status) stays
// available to every staff role that can open the page.
function mayReadAcademicData(session) {
  return !isRegistrar(session);
}

// Stable comparators for the roster. Missing values (no average, no rank, no
// stream) sort last in BOTH directions — a missing average is not a zero and a
// missing rank is not the last rank. Ties fall back to grade, name and student
// ID so pagination never shuffles equal rows between pages.
function compareStudentEntries(a, b, key, direction) {
  const sa = a.student;
  const sb = b.student;
  const nameA = `${sa.firstName || ''} ${sa.lastName || ''}`.trim();
  const nameB = `${sb.firstName || ''} ${sb.lastName || ''}`.trim();
  const text = (x, y) => String(x == null ? '' : x)
    .localeCompare(String(y == null ? '' : y), undefined, { sensitivity: 'base', numeric: true });
  const numeric = (x, y) => {
    const xMissing = x === null || x === undefined || x === '';
    const yMissing = y === null || y === undefined || y === '';
    if (xMissing && yMissing) return 0;
    if (xMissing) return 1;
    if (yMissing) return -1;
    return (Number(x) - Number(y)) * direction;
  };

  let primary = 0;
  if (key === 'average') primary = numeric(a.avg, b.avg);
  else if (key === 'rank') primary = numeric(a.rank, b.rank);
  else if (key === 'name') primary = text(nameA, nameB) * direction;
  else if (key === 'studentId') primary = text(sa.studentId, sb.studentId) * direction;
  else if (key === 'grade') primary = numeric(Number(sa.grade), Number(sb.grade));
  else if (key === 'status') primary = text(sa.status || 'active', sb.status || 'active') * direction;
  else if (key === 'risk') primary = text(sa.riskLevel || 'Safe', sb.riskLevel || 'Safe') * direction;
  if (primary !== 0) return primary;

  if (key !== 'grade') {
    const byGrade = Number(sa.grade) - Number(sb.grade);
    if (byGrade !== 0) return byGrade;
  }
  if (key !== 'name') {
    const byName = text(nameA, nameB);
    if (byName !== 0) return byName;
  }
  if (key !== 'grade') {
    const bySection = text(sa.section, sb.section);
    if (bySection !== 0) return bySection;
  }
  return text(sa.studentId, sb.studentId);
}

// The directory needs identities, placement and enrollment facts — not contact
// details, medical notes, documents or card secrets. Callers can opt into this
// narrow projection; every existing caller that omits the flag keeps receiving
// the full (still password-free) record it already uses.
const DIRECTORY_FIELDS = [
  'studentId', 'firstName', 'lastName', 'grade', 'section', 'stream',
  'profileImage', 'status', 'isSuspended', 'riskLevel', 'academicYear',
  'admissionDate', 'admittedGrade', 'suspensionReason'
].join(' ');

// The roster. Response pagination and sorting live here so the client never
// downloads a whole school to display one page. A rank is a class rank: it is
// calculated across every student in the visible students' grade/section, not
// across the current search or status filter, so narrowing the table never
// changes what "first in class" means. Only the visible page's metrics are
// returned, so a school of thousands does not ship thousands of averages.
router.get('/students', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  const {
    search, grade, risk, suspended, section, sex, stream, year, status,
    attention, page, limit, sort, dir
  } = req.query;
  const filter = { schoolId: school_id };
  if (search) {
    const safe = escapeRegex(search);
    filter.$or = [
      { firstName: new RegExp(safe, 'i') },
      { lastName: new RegExp(safe, 'i') },
      // The student ID is the admission number families and staff use.
      { studentId: new RegExp(safe, 'i') }
    ];
  }
  const parsedGrade = grade ? parseInt(grade, 10) : null;
  if (parsedGrade) filter.grade = parsedGrade;
  if (risk && risk !== 'all') filter.riskLevel = risk;
  if (section) filter.section = section;
  if (sex) filter.sex = sex;
  if (stream) filter.stream = stream;
  if (year) filter.academicYear = year;
  if (status && status !== 'all') filter.status = status;
  if (attention === '1' || attention === 'true') filter.riskLevel = { $in: ATTENTION_RISKS };
  // The client sends 'true'/'false' from the status dropdown; '1'/'0' is the
  // older spelling still used by a few callers.
  if (suspended === '1' || suspended === 'true') filter.isSuspended = true;
  if (suspended === '0' || suspended === 'false') filter.isSuspended = false;

  const canSeeAcademics = mayReadAcademicData(req.session);
  const wantsMetrics = canSeeAcademics
    && (req.query.metrics === '1' || req.query.metrics === 'true');
  const directoryOnly = req.query.fields === 'directory';
  const projection = directoryOnly ? DIRECTORY_FIELDS : SENSITIVE_EXCLUDE;
  const sortKey = ['name', 'studentId', 'grade', 'average', 'rank', 'status', 'risk'].includes(String(sort))
    ? String(sort)
    : 'grade';
  const sortDirection = dir === 'desc' ? -1 : 1;
  const paged = page !== undefined || limit !== undefined;
  const requestedPage = Math.max(1, parseInt(page, 10) || 1);
  const pageSize = Math.min(200, Math.max(1, parseInt(limit, 10) || 25));

  try {
    const sectionFilter = { schoolId: school_id };
    if (parsedGrade) sectionFilter.grade = parsedGrade;

    // One batch of queries for the roster and every filter option. Averages are
    // computed in one pass over the school's subjects and marks (see
    // classListAverages); the old per-student loop made N×2 queries.
    const [rows, sections, streams, grades, years] = await Promise.all([
      Student.find(filter).select(projection).lean(),
      Student.distinct('section', sectionFilter),
      Student.distinct('stream', { schoolId: school_id }),
      Student.distinct('grade', { schoolId: school_id }),
      Student.distinct('academicYear', { schoolId: school_id })
    ]);

    const entries = rows.map((student) => ({ student, avg: null, rank: null }));
    if (wantsMetrics) {
      // Build the ranking cohort from the whole classes represented on this
      // filtered page. Searching for one student or switching to "Active"
      // must not turn the second-best student into first in the class.
      const classPairs = [];
      const classKeys = new Set();
      rows.forEach((student) => {
        const key = `${student.grade}|${student.section ?? ''}`;
        if (classKeys.has(key)) return;
        classKeys.add(key);
        classPairs.push({ grade: student.grade, section: student.section ?? null });
      });
      const classmates = classPairs.length
        ? await Student.find({ schoolId: school_id, $or: classPairs })
          .select('studentId grade section stream')
          .lean()
        : [];
      const averages = await classListAverages(school_id, classmates);
      const ranks = new Map();
      const groups = new Map();
      classmates.forEach((student) => {
        const key = `${student.grade}|${student.section ?? ''}`;
        if (!groups.has(key)) groups.set(key, []);
        groups.get(key).push({
          _id: student._id,
          avg: averages.get(String(student._id)) ?? null
        });
      });
      groups.forEach((group) => {
        group.filter((entry) => entry.avg !== null)
          .sort((a, b) => b.avg - a.avg)
          .forEach((entry, index) => { ranks.set(String(entry._id), index + 1); });
      });
      entries.forEach((entry) => {
        entry.avg = averages.get(String(entry.student._id)) ?? null;
        entry.rank = ranks.get(String(entry.student._id)) ?? null;
      });
    }

    entries.sort((a, b) => compareStudentEntries(a, b, sortKey, sortDirection));
    const total = entries.length;
    const pages = paged ? Math.max(1, Math.ceil(total / pageSize)) : 1;
    const currentPage = paged ? Math.min(requestedPage, pages) : 1;
    const start = paged ? (currentPage - 1) * pageSize : 0;
    const visible = paged ? entries.slice(start, start + pageSize) : entries;

    const metrics = {};
    if (wantsMetrics) {
      visible.forEach((entry) => {
        const key = `${entry.student.grade}|${entry.student.section}`;
        (metrics[key] = metrics[key] || []).push({
          studentId: entry.student.studentId,
          avg: entry.avg,
          rank: entry.rank
        });
      });
    }

    res.json({
      students: visible.map((entry) => entry.student),
      metrics,
      sections: sections.filter(Boolean).sort(),
      streams: streams.filter(Boolean).sort(),
      grades: grades.filter((g) => g !== null && g !== undefined).sort((a, b) => a - b),
      years: years.filter(Boolean).sort().reverse(),
      total,
      page: currentPage,
      limit: paged ? pageSize : total,
      pages
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// One round trip for the director's overview cards. Every figure is derived
// from this school's records: counts from the roster itself, and the average
// from students whose complete marks exist. No mark means no contribution —
// never a zero. The registrar can see enrolment and attention counts but not
// academic averages, matching the rest of that role's workspace.
router.get('/students/overview', requireAdmin, async (req, res) => {
  const { school_id } = req.session;
  try {
    const students = await Student.find({ schoolId: school_id })
      .select('studentId grade section stream status isSuspended riskLevel academicYear')
      .lean();

    const statusCounts = {};
    const riskCounts = {};
    const gradeCounts = {};
    let active = 0;
    let suspended = 0;
    let attention = 0;

    students.forEach((student) => {
      const status = student.status || 'active';
      statusCounts[status] = (statusCounts[status] || 0) + 1;
      if (status === 'active' && !student.isSuspended) active += 1;
      if (student.isSuspended || status === 'suspended') suspended += 1;
      const risk = student.riskLevel || 'Safe';
      riskCounts[risk] = (riskCounts[risk] || 0) + 1;
      if (ATTENTION_RISKS.includes(risk)) attention += 1;
      const grade = Number(student.grade);
      if (Number.isFinite(grade)) gradeCounts[grade] = (gradeCounts[grade] || 0) + 1;
    });

    let average = null;
    let averageCount = 0;
    const academicsAvailable = mayReadAcademicData(req.session);
    if (academicsAvailable && students.length) {
      const averages = await classListAverages(school_id, students);
      let sum = 0;
      averages.forEach((value) => {
        if (value !== null) {
          sum += value;
          averageCount += 1;
        }
      });
      if (averageCount > 0) average = Math.round((sum / averageCount) * 100) / 100;
    }

    res.json({
      total: students.length,
      active,
      suspended,
      attention,
      statusCounts,
      riskCounts,
      gradeCounts,
      average,
      averageCount,
      academicsAvailable
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The registrar's own enrollment form. It asks for everything the public
// registration wizard asks for — guardian details, Fayda scans, photos, the
// previous report card, a password — so a walk-in family can be enrolled without
// sending the applicant home to fill in a web form first. The wizard and this
// route share utils/accountIds.js so both mint student ids and parent usernames
// the same way.
// A single uploader has one size cap for every field it accepts, so this is set to
  // the document ceiling: a Fayda scan or report card has to fit, and the browser
  // enforces the tighter photo cap on the portrait fields before the upload starts.
  const ENROLLMENT_UPLOAD = makeUploader('registrations', ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf'], DOC_MB).upload.fields([
  { name: 'studentPhoto', maxCount: 1 },
  { name: 'reportCard', maxCount: 1 },
  { name: 'parentPhoto', maxCount: 1 },
  { name: 'studentFayda', maxCount: 1 },
  { name: 'parentFayda', maxCount: 1 },
  // Payment receipt, kept on disk here and referenced from the Payment row below.
  { name: 'receipt', maxCount: 1 }
]);

// Ad-hoc record scans attached to a student's profile (birth certificates,
// transfer letters, fee clearance, health notes). Off by default for a student
// sub-form, so describing them requires the caller to pick a type.
const STUDENT_DOC_UPLOAD = makeUploader(
  'students',
  ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx'],
  DOC_MB
).upload.single('file');

// Bulk CSV import. Parsed server-side, row by row, so a bad row does not
// stop the rest of the file from importing. Shared by the student roster and
// the marks import below — both read files this system exported itself.
const CSV_IMPORT_UPLOAD = makeUploader('imports', ['.csv', '.txt'], DOC_MB).upload.single('file');

// Tiny CSV reader. Handles quoted values and commas inside quotes, which is all a
// generated sheet exported from Excel/XLSX will throw at us.
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 1; } else { inQuotes = false; }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(field); field = '';
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

// Excel and our own CSV exports prepend a UTF-8 BOM. Write it as a char code
// rather than a literal so the source file stays plain ASCII.
function stripBom(s) {
  return s && s.charCodeAt(0) === 0xfeff ? s.slice(1) : s;
}

// Collapse a CSV header into one of the aliases the import form documents.
// The export screens ship their own column names (First, Last, Student ID,
// Acad Year...), so those are aliases too: a file this system exported must
// import back without renaming columns by hand.
const CSV_HEADER_ALIASES = {
  firstname: 'firstName', first_name: 'firstName', first: 'firstName', 'first name': 'firstName', 'given name': 'firstName',
  lastname: 'lastName', last_name: 'lastName', last: 'lastName', 'last name': 'lastName', surname: 'lastName', familyname: 'lastName',
  'student id': 'studentId', studentid: 'studentId',
  name: 'name', subject: 'subject', score: 'score', source: 'source',
  semester: 'semester', term: 'semester',
  sex: 'sex', gender: 'sex', age: 'age',
  email: 'email', phone: 'phone', mobilenumber: 'phone', mobile: 'phone', phonenumber: 'phone',
  faydaid: 'faydaId', fayda: 'faydaId', faydanumber: 'faydaId',
  guardianname: 'guardianName', guardname: 'guardianName', parentname: 'guardianName', guardian: 'guardianName',
  guardianphone: 'guardianPhone', parentphone: 'guardianPhone', guardianphonenumber: 'guardianPhone',
  guardianemail: 'guardianEmail', parentemail: 'guardianEmail', guardianemailaddress: 'guardianEmail',
  grade: 'grade', class: 'grade', level: 'grade',
  section: 'section',
  stream: 'stream',
  academicyear: 'academicYear', 'acad year': 'academicYear', year: 'academicYear', 'academic year': 'academicYear'
};

function mapCsvRowToFields(header, cells) {
  const out = {};
  header.forEach((h, i) => {
    const key = CSV_HEADER_ALIASES[String(h || '').trim().toLowerCase().replace(/\s+/g, ' ')];
    if (key) out[key] = String(cells[i] == null ? '' : cells[i]).trim();
  });
  return out;
}

router.post('/students', requireAdmin, admissionsOnly, ENROLLMENT_UPLOAD, async (req, res) => {
  const { school_id } = req.session;
  const b = req.body || {};
  const files = req.files || {};
  const one = (name) => (files[name] && files[name][0]) || null;
  const {
    firstName, lastName, grade, section, stream, academicYear, email, sex, age,
    phone, faydaId, password, allergies, diet, dietNote, medicalInfo,
    previousSchool, address, emergencyContacts, admissionDate, admittedGrade, admissionNotes,
    guardianName, guardianPhone, guardianAge, guardianEmail,
    guardianOccupation, guardianFaydaId, parentPassword,
    paymentMethod, paymentReference, paymentRawText, paymentAmount
  } = b;

  const medical = parseJsonField(medicalInfo);
  const prevSchool = parseJsonField(previousSchool);
  const homeAddress = parseAddressField(address);
  const contacts = parseEmergencyContactsField(emergencyContacts);
  const admissionDateValue = admissionDate ? new Date(admissionDate) : null;
  try {
    if (!firstName || !lastName || !grade) {
      return res.status(400).json({ error: 'First Name, Last Name, and Grade are required.' });
    }
    const streamErr = validateStream(grade, stream);
    if (streamErr) return res.status(400).json({ error: streamErr });

    // A malformed admission date would persist as an invalid Date and then read
    // back as "never". Reject it before anything is written.
    if (admissionDate && Number.isNaN(admissionDateValue.getTime())) {
      return res.status(400).json({ error: 'Admission date is not a valid date.' });
    }

    // Every new enrollment must belong to the one current academic year. This is
    // checked here, not just in the form, because the endpoint is also reachable
    // from API clients and the registrar's upload path.
    const enrollmentYear = await getRegistrationAcademicYear(school_id);
    if (!enrollmentYear) {
      return res.status(409).json({ error: registrationClosedMessage(), code: 'no_current_academic_year' });
    }
    const postedAcademicYear = String(academicYear || '').trim();
    if (postedAcademicYear && postedAcademicYear !== enrollmentYear.name) {
      return res.status(409).json({
        error: `The submitted academic year (${postedAcademicYear}) is not the current year (${enrollmentYear.name}). Refresh the form and try again.`,
        code: 'stale_academic_year',
        currentAcademicYear: enrollmentYear.name
      });
    }

    // Payment follows the school's own settings, the same rules the public wizard
    // enforces, so a student cannot enter by the front desk more cheaply than by
    // the website. Checked before anything is written: a rejected enrolment must
    // not leave a half-created student and parent behind.
    //
    // Defaults mirror the wizard's own fallback when a school has never saved
    // payment settings (registrar.js): optional, zero, receipt expected.
    const settings = await SchoolPaymentSettings.findOne({ schoolId: school_id });
    const payMode = settings ? settings.mode : 'optional';
    const payCurrency = (settings && settings.currency) || 'ETB';
    const receiptFile = one('receipt');
    const receiptPath = receiptFile ? `/uploads/registrations/${receiptFile.filename}` : '';
    const extracted = paymentRawText ? (extractFromText(paymentRawText) || {}) : {};
    const payReference = String(paymentReference || extracted.reference || '').trim();

    if (payMode === 'required') {
      if (!receiptPath) {
        return res.status(400).json({ error: 'This school requires payment. Upload a receipt to continue.', paymentRequired: true });
      }
      if (!payReference) {
        return res.status(400).json({ error: 'Receipt could not be verified. Please enter the reference manually.', paymentRequired: true });
      }
    }

    // One receipt pays for one student. A reference already on file -- whether on a
    // wizard registration or a recorded payment -- means this receipt is being
    // re-used. Scoped to the school so another tenant's reference cannot block a
    // legitimate enrolment.
    if (payReference) {
      const dupReg = await Registration.findOne({
        schoolId: school_id,
        $or: [{ 'payment.reference': payReference }, { 'payment.receiptExtracted.reference': payReference }]
      });
      const dupPay = await Payment.findOne({
        schoolId: school_id,
        reference: payReference
      });
      if (dupReg || dupPay) {
        return res.status(409).json({
          error: 'This receipt has already been used for another student or payment. One receipt can only be used once.',
          duplicate: true,
          duplicateOf: dupReg ? String(dupReg._id) : `payment:${String(dupPay._id)}`
        });
      }
    }

    // A blank Student ID means "issue one", which is how the wizard behaves.
    // A typed one is still honoured, so a school that hands out its own ids keeps
    // doing so.
    let studentId = String(b.studentId || '').trim();
    if (!studentId) {
      studentId = await generateStudentId(school_id);
    } else if (await Student.exists({ schoolId: school_id, studentId })) {
      return res.status(400).json({ error: 'Student with this ID already exists.' });
    }

    const studentPhoto = one('studentPhoto');
    const reportCard = one('reportCard');
    const studentFaydaFile = one('studentFayda');

    // A password typed here is the family's own; blank falls back to the
    // school default and still forces a change on first sign-in. Keep the
    // plaintext so the welcome email can tell the family what to type.
    const studentPassword = String(password || '').trim() || STUDENT_DEFAULT_PASSWORD;
    const studentMustChange = !String(password || '').trim();

const student = await Student.create({
      schoolId: school_id,
      studentId,
      firstName,
      lastName,
      grade: parseInt(grade),
      section: section || 'A',
      stream: parseInt(grade) > 10 ? (stream || null) : null,
      academicYear: enrollmentYear.name,
      email: email || '',
      phone: String(phone || '').trim(),
      sex: sex || 'M',
      age: age ? parseInt(age) : null,
      passwordHash: await bcrypt.hash(studentPassword, 10),
      mustChangePassword: studentMustChange,
      profileImage: studentPhoto ? `/uploads/registrations/${studentPhoto.filename}` : '',
      // The number as well as the scan; the scan alone is not searchable.
      faydaId: String(faydaId || '').trim(),
      faydaIdPath: studentFaydaFile ? `/uploads/registrations/${studentFaydaFile.filename}` : '',
      allergies: Array.isArray(allergies) ? allergies : String(allergies || '').split(',').map(s => s.trim()).filter(Boolean),
      diet: diet || 'regular',
      dietNote: dietNote || '',
      // Stage 2 record fields: home address, emergency contacts and admission
      // details were being sent by the registrar's form and the wizard but were
      // silently stripped by Mongoose strict mode, so they never reached the DB.
      address: homeAddress || {},
      emergencyContacts: contacts || [],
      admissionDate: admissionDateValue,
      admittedGrade: admittedGrade ? parseInt(admittedGrade) : null,
      admissionNotes: String(admissionNotes || '').trim(),
      // First day in this school. The student is active from the moment the
      // registrar records the enrolment, so the status trail starts here too.
      academicHistory: [{ type: 'enrollment', toGrade: parseInt(grade), reason: 'Enrolled', date: new Date() }],
      statusHistory: [{ status: 'active', reason: 'Enrolled', date: new Date(), changedBy: String(req.session.full_name || req.session.username || req.session.admin_id) }],
      isVerified: true
    });

    await ensureStudentEnrollment({
      schoolId: school_id,
      student,
      year: enrollmentYear,
      source: 'registration',
      notes: 'Created from the registrar student form.'
    });

    // The previous report card is a document on the student record, exactly as
    // the wizard stores it, so the registrar's screen can show it later.
    if (reportCard) {
      student.documents = [{
        filePath: `/uploads/registrations/${reportCard.filename}`,
        fileName: reportCard.originalname,
        type: 'report-card',
        mimeType: reportCard.mimetype || '',
        sizeBytes: reportCard.size || 0,
        uploadedAt: new Date(),
        uploadedBy: String(req.session.admin_id)
      }];
      student.markModified('documents');
      await student.save();
    }
    if (medical) {
      student.medicalInfo = {
        allergies: String(medical.allergies || ''),
        medications: String(medical.medications || ''),
        conditions: String(medical.conditions || ''),
        bloodType: String(medical.bloodType || '')
      };
      student.markModified('medicalInfo');
      await student.save();
    }
    if (prevSchool) {
      const ps = String(prevSchool.name || '').trim();
      if (ps) {
        student.previousSchool = {
          name: ps,
          address: String(prevSchool.address || ''),
          attendedFrom: prevSchool.attendedFrom ? new Date(prevSchool.attendedFrom) : null,
          attendedTo: prevSchool.attendedTo ? new Date(prevSchool.attendedTo) : null,
          leavingReason: String(prevSchool.leavingReason || '')
        };
        student.markModified('previousSchool');
        await student.save();
      }
    }

    // The guardian account. Without one the family portal has nothing to sign
    // into, which is why the wizard always collects these fields.
    let parent = null;
    let parentPasswordValue = '';
    const guardianFullName = String(guardianName || '').trim();
    if (guardianFullName) {
      const g = splitName(guardianFullName, 'Parent');
      const parentPhoto = one('parentPhoto');
      const parentFaydaFile = one('parentFayda');
      const parentUsername = await generateUniqueUsername(school_id, g.firstName, g.lastName);
      const chosen = String(parentPassword || '').trim();
      parentPasswordValue = chosen || crypto.randomBytes(9).toString('base64url');
      parent = await Parent.create({
        schoolId: school_id,
        username: parentUsername,
        fullName: guardianFullName,
        passwordHash: await bcrypt.hash(parentPasswordValue, 10),
        email: guardianEmail || '',
        phone: guardianPhone || '',
        age: guardianAge ? parseInt(guardianAge) : null,
        faydaId: guardianFaydaId || '',
        faydaIdPath: parentFaydaFile ? `/uploads/registrations/${parentFaydaFile.filename}` : '',
        profileImage: parentPhoto ? `/uploads/registrations/${parentPhoto.filename}` : '',
        occupation: guardianOccupation || '',
        studentIds: [student.studentId],
        mustChangePassword: !chosen
      });
    }

    const token = generateVerificationToken();
    await StudentVerification.create({ schoolId: school_id, studentId, token, verified: false, createdAt: new Date() });

    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_create', targetType: 'student', targetId: studentId, details: { guardianCreated: !!parent } });

    // Credentials email. The front-desk enrolment created a Student (and often a
    // guardian) account with a password the family may not have chosen, so both
    // get their sign-in details. Fire-and-forget: a mail failure must never roll
    // back an enrolment that is already in the database.
    const studentFullName = `${firstName} ${lastName}`.trim();
    if (email) {
      sendWelcomeWithCredentials({
        to: email,
        fullName: studentFullName,
        username: studentId,
        password: studentPassword,
        portal: 'Student Portal'
      }).catch((e) => console.error('[admin.js] student welcome email failed:', e.message));
    }
    if (parent && guardianEmail) {
      sendWelcomeWithCredentials({
        to: guardianEmail,
        fullName: guardianFullName,
        username: parent.username,
        password: parentPasswordValue,
        portal: 'Family (Parent) Portal'
      }).catch((e) => console.error('[admin.js] guardian welcome email failed:', e.message));
    }

    // Free admission: nothing to collect. Optional: only when a receipt came in.
    // Required: already guaranteed by the check above.
    //
    // Unlike the wizard there is no separate "verify" step, because there is no
    // remote applicant to wait for -- the registrar physically took the money, so
    // they are the verifier and the row is written as already verified.
    let payment = null;
    if (payMode !== 'free' && receiptPath) {
      payment = await Payment.create({
        schoolId: school_id,
        amount: Number(paymentAmount) || (settings && settings.amount) || 0,
        currency: payCurrency,
        method: paymentMethod || 'Receipt',
        reference: payReference,
        senderName: guardianFullName || `${firstName} ${lastName}`,
        senderPhone: guardianPhone || phone || '',
        receivedAt: new Date(),
        status: 'verified',
        receipt: {
          filePath: receiptPath,
          fileName: receiptFile.originalname || '',
          rawText: paymentRawText || '',
          extracted
        },
        verifiedBy: req.session.full_name || req.session.username || String(req.session.admin_id),
        verifiedAt: new Date(),
        notes: `Recorded by registrar for student ${studentId}.`
      });
      await logAudit({
        schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'enrolment_payment_record', targetType: 'student', targetId: studentId,
        details: { amount: payment.amount, reference: payReference, mode: payMode }
      });
    }

    res.json({
      student,
      verificationToken: token,
      // Surfaced so the registrar can write it down instead of having to dig the
      // family account out of the staff screen afterwards.
      parent: parent ? { username: parent.username, temporaryPasswordGiven: !!String(parentPassword || '').trim() } : null,
      payment: payment ? { id: String(payment._id), amount: payment.amount, reference: payment.reference } : null,
      paymentMode: payMode
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/students/:id', requireAdmin, placementEditorOnly, async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });

    // The academic coordinator edits placement (grade/section/stream) only —
    // moving a student between classes is academic work — while the registrar
    // keeps the whole enrollment record (item 7). Reject the rest explicitly so
    // the coordinator's form can never accidentally correct a biography.
    const academic = isAcademic(req.session);
    if (academic) {
      const placementOnly = ['grade', 'section', 'stream'];
      const tried = Object.keys(req.body || {}).filter((k) => req.body[k] !== undefined && req.body[k] !== '' && !placementOnly.includes(k));
      if (tried.length > 0) {
        return res.status(403).json({
          error: `Only grade, section and stream may be changed by an academic coordinator (tried: ${tried.join(', ')}).`
        });
      }
    }

    const oldStudentId = student.studentId;
    const before = { grade: student.grade, section: student.section, stream: student.stream };
    const {
      studentId, firstName, lastName, grade, section, stream, academicYear, email, sex, age,
      phone, faydaId, allergies, diet, dietNote, medicalInfo, previousSchool,
      address, emergencyContacts, admissionDate, admittedGrade, admissionNotes
    } = req.body;

    if (grade && validateStream(grade, stream)) {
      return res.status(400).json({ error: validateStream(grade, stream) });
    }

    if (studentId && studentId !== oldStudentId) {
      const conflict = await Student.findOne({ schoolId: school_id, studentId });
      if (conflict) return res.status(400).json({ error: 'Student with this ID already exists.' });
      student.studentId = studentId;
      await cascadeStudentId(school_id, oldStudentId, studentId);
    }
    if (firstName) student.firstName = firstName;
    if (lastName) student.lastName = lastName;
    if (grade) student.grade = parseInt(grade);
    if (section) student.section = section;
    student.stream = grade > 10 ? (stream || null) : null;
    if (academicYear !== undefined) student.academicYear = academicYear;
    if (email !== undefined) student.email = email;
    if (sex) student.sex = sex;
    if (age) student.age = parseInt(age);

    // Stage 2 profile fields. Before these assignments the registrar's edit
    // screen could only ever touch the basics; phone, health, address and
    // contact details were collected on entry and then never editable again.
    if (phone !== undefined) student.phone = String(phone || '');
    if (faydaId !== undefined) student.faydaId = String(faydaId || '').trim();
    if (allergies !== undefined) {
      student.allergies = Array.isArray(allergies)
        ? allergies
        : String(allergies || '').split(',').map(s => s.trim()).filter(Boolean);
    }
    if (diet !== undefined) student.diet = diet || 'regular';
    if (dietNote !== undefined) student.dietNote = String(dietNote || '');
    const medical = parseJsonField(medicalInfo);
    if (medical && typeof medical === 'object') {
      student.medicalInfo = {
        allergies: String(medical.allergies || ''),
        medications: String(medical.medications || ''),
        conditions: String(medical.conditions || ''),
        bloodType: String(medical.bloodType || '')
      };
      student.markModified('medicalInfo');
    }
    const prevSchoolEdit = parseJsonField(previousSchool);
    if (prevSchoolEdit && typeof prevSchoolEdit === 'object') {
      const ps = String(prevSchoolEdit.name || '').trim();
      student.previousSchool = {
        name: ps,
        address: String(prevSchoolEdit.address || ''),
        attendedFrom: prevSchoolEdit.attendedFrom ? new Date(prevSchoolEdit.attendedFrom) : null,
        attendedTo: prevSchoolEdit.attendedTo ? new Date(prevSchoolEdit.attendedTo) : null,
        leavingReason: String(prevSchoolEdit.leavingReason || '')
      };
      student.markModified('previousSchool');
    }
    const homeAddressEdit = parseAddressField(address);
    if (address !== undefined) {
      student.address = homeAddressEdit || {};
      student.markModified('address');
    }
    const contactsEdit = parseEmergencyContactsField(emergencyContacts);
    if (emergencyContacts !== undefined) {
      student.emergencyContacts = contactsEdit || [];
      student.markModified('emergencyContacts');
    }
    if (admissionDate !== undefined) {
      const d = admissionDate ? new Date(admissionDate) : null;
      if (admissionDate && Number.isNaN(d.getTime())) {
        return res.status(400).json({ error: 'Admission date is not a valid date.' });
      }
      student.admissionDate = d;
    }
    if (admittedGrade !== undefined) student.admittedGrade = admittedGrade ? parseInt(admittedGrade) : null;
    if (admissionNotes !== undefined) student.admissionNotes = String(admissionNotes || '');
    await student.save();

    // Placement moves are the change that matters (item 7): name/ID corrections
    // are routine, but moving a student between classes changes their teachers
    // and cohort, so the audit records exactly what moved and who moved it.
    const after = { grade: student.grade, section: student.section, stream: student.stream };
    const placementChanged = ['grade', 'section', 'stream'].filter((k) => String(before[k] ?? '') !== String(after[k] ?? ''));
    await logAudit({
      schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'student_update', targetType: 'student', targetId: student.studentId,
      details: { placementChanged, placement: placementChanged.length ? { before, after } : undefined, editedBy: req.session.role }
    });

    res.json({ student });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

async function cascadeStudentId(schoolId, oldId, newId) {
  const updates = [
    Mark.updateMany({ schoolId, studentId: oldId }, { studentId: newId }),
    ExamSession.updateMany({ schoolId, studentId: oldId }, { studentId: newId }),
    StudentWarning.updateMany({ schoolId, studentId: oldId }, { studentId: newId }),
    BehaviorEvent.updateMany({ schoolId, studentId: oldId }, { studentId: newId }),
    Report.updateMany({ schoolId, targetId: oldId }, { targetId: newId }),
    Notification.updateMany({ schoolId, targetStudent: oldId }, { targetStudent: newId }),
    StudentVerification.updateMany({ schoolId, studentId: oldId }, { studentId: newId })
  ];
  await Promise.all(updates);
}

router.put('/students/:id/suspend', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  const { school_id } = req.session;
  const { reason } = req.body;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    student.isSuspended = true;
    student.suspensionReason = reason || 'Suspended by admin';
    student.status = 'suspended';
    student.isOnline = false;
    student.statusHistory.push({
      status: 'suspended',
      reason: reason || 'Suspended by admin',
      changedBy: String(req.session.full_name || req.session.username || req.session.admin_id)
    });
    await student.save();
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_suspend', targetType: 'student', targetId: student.studentId });
    res.json({ student });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/students/:id/restore', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    student.isSuspended = false;
    student.suspensionReason = '';
    student.status = 'active';
    student.statusHistory.push({
      status: 'active',
      reason: 'Restored by admin',
      changedBy: String(req.session.full_name || req.session.username || req.session.admin_id)
    });
    await student.save();
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_restore', targetType: 'student', targetId: student.studentId });
    res.json({ student });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Student documents (Stage 2) ----
const STUDENT_DOC_TYPES = ['identity', 'birth-certificate', 'report-card', 'transfer-letter', 'medical', 'fee-clearance', 'other'];

router.post('/students/:id/documents', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_DOCUMENTS), STUDENT_DOC_UPLOAD, async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No file uploaded.' });
    const type = String(req.body.type || 'other').trim();
    if (!STUDENT_DOC_TYPES.includes(type)) return res.status(400).json({ error: 'Document type is not recognised.' });
    const document = {
      filePath: `/uploads/students/${file.filename}`,
      fileName: file.originalname || '',
      type,
      description: String(req.body.description || '').trim(),
      mimeType: file.mimetype || '',
      sizeBytes: file.size || 0,
      uploadedAt: new Date(),
      uploadedBy: String(req.session.full_name || req.session.username || req.session.admin_id)
    };
    student.documents.push(document);
    await student.save();
    // The pushed entry above is the cast subdocument with its own _id; returning
    // the caller's plain `document` object would hand back a record without one,
    // so the client could never point a delete at it.
    const saved = student.documents[student.documents.length - 1];
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_document_upload', targetType: 'student', targetId: student.studentId, details: { name: document.fileName, type: document.type } });
    res.status(201).json({ document: saved });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/students/:id/documents/:docId', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_DOCUMENTS), async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    const doc = student.documents.find((d) => String(d._id) === String(req.params.docId));
    if (!doc) return res.status(404).json({ error: 'Document not found' });
    student.documents = student.documents.filter((d) => String(d._id) !== String(req.params.docId));
    await student.save();
    if (doc.filePath && !doc.filePath.includes('registrations/')) {
      try {
        const fs = require('fs');
        const filePath = require('path').resolve(__dirname, '..', '..', doc.filePath);
        fs.unlinkSync(filePath);
      } catch { /* the scan may already be gone or live under registrations/ */ }
    }
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_document_delete', targetType: 'student', targetId: student.studentId, details: { name: doc.fileName } });
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Student exam integrity record ----
// Every proctored observation recorded on a sitting belonging to this student,
// newest first. Camera snapshots stay in the private evidence store; this only
// returns the authenticated staff URL for each referenced file, so the student
// file can show the same evidence the proctoring report shows without copying
// the image into public uploads.
async function loadStudentExamRecord(schoolId, student) {
  const sessions = await ExamSession.find({
    schoolId,
    studentId: student.studentId,
    'cheatEvents.0': { $exists: true }
  }).select('examId status startTime cheatEvents').lean();

  const examIds = [...new Set(sessions.map((s) => String(s.examId)))];
  const exams = examIds.length
    ? await Exam.find({ _id: { $in: examIds }, schoolId }).select('title gradeLevel').lean()
    : [];
  const examMap = {};
  exams.forEach((e) => { examMap[String(e._id)] = e; });

  const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.studentId;
  const events = [];
  for (const session of sessions) {
    const exam = examMap[String(session.examId)];
    for (const raw of (session.cheatEvents || [])) {
      const e = serializeProctorEvent(raw);
      const record = {
        ...e,
        sessionId: String(session._id),
        examId: String(session.examId),
        examTitle: exam ? exam.title : 'Exam',
        examGradeLevel: exam ? exam.gradeLevel : null,
        sessionStatus: session.status,
        sessionStartTime: session.startTime,
        studentId: student.studentId,
        studentObjectId: String(student._id),
        studentName,
        grade: student.grade,
        section: student.section
      };
      if (e.evidenceFile) {
        record.evidenceUrl = `/api/exams/proctor/evidence/${session._id}/${encodeURIComponent(e.evidenceFile)}`;
      }
      events.push(record);
    }
  }
  events.sort((a, b) => new Date(b.at) - new Date(a.at));
  return {
    events,
    evidence: events.filter((e) => e.evidenceUrl)
  };
}

async function findStudentForRecord(schoolId, id) {
  let student = null;
  if (mongoose.Types.ObjectId.isValid(String(id))) {
    student = await Student.findOne({ _id: id, schoolId }).lean();
  }
  if (!student) student = await Student.findOne({ studentId: String(id), schoolId }).lean();
  return student;
}

// Camera photos attached to a student's proctored sittings. The registrar and
// academic coordinator both open the student file, so this follows the student
// record's read permission rather than exams-only academic data access.
router.get('/students/:id/exam-evidence', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_VIEW), async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await findStudentForRecord(school_id, req.params.id);
    if (!student) return res.status(404).json({ error: 'Not found' });
    const { evidence } = await loadStudentExamRecord(school_id, student);
    res.json({
      student: {
        _id: String(student._id),
        studentId: student.studentId,
        name: `${student.firstName || ''} ${student.lastName || ''}`.trim()
      },
      evidence,
      total: evidence.length
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Student audit timeline (Stage 2) ----
// One read over the student's own record, in the order consent/care staff mean
// when they ask "what happened to this student?". The big work of finding the
// school is a single indexed lookup; the sub-arrays are part of the same doc.
router.get('/students/:id/timeline', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_VIEW), async (req, res) => {
  const { school_id } = req.session;
  try {
    const student = await findStudentForRecord(school_id, req.params.id);
    if (!student) return res.status(404).json({ error: 'Not found' });
    const entries = [];
    const push = (date, kind, title, details, by, extra) => {
      if (!date) return null;
      const entry = { date: new Date(date).toISOString(), kind, title, details: details || '', by: by || '' };
      if (extra) Object.assign(entry, extra);
      entries.push(entry);
      return entry;
    };
    push(student.createdAt || student.lastUpdated, 'created', 'Student record created');
    (student.academicHistory || []).forEach((h) => push(h.date, 'academic', h.type, h.reason || h.notes || '', h.changedBy));
    (student.statusHistory || []).forEach((h) => push(h.date, 'status', h.status, h.reason || '', h.changedBy));
    (student.documents || []).forEach((d) => push(d.uploadedAt, 'document', `Document uploaded: ${d.fileName}`, d.description || '', d.uploadedBy));
    push(student.admissionDate, 'academic', 'Admission recorded', student.admissionNotes || '', '');
    if (student.address && Object.keys(student.address).length) {
      push(student.createdAt || student.lastUpdated, 'profile', 'Profile updated', 'Home address on record', '');
    }
    // Exam observations (camera alerts, invigilator flags, focus loss) are part
    // of the same record. Camera events keep their private evidence URL so the
    // activity feed can show the photo inline too.
    const examRecord = await loadStudentExamRecord(school_id, student);
    for (const ev of examRecord.events) {
      const extra = ev.evidenceUrl ? { evidenceUrl: ev.evidenceUrl, evidenceLabel: ev.label } : undefined;
      push(
        ev.at,
        'exam',
        `${ev.label} — ${ev.examTitle}`,
        ev.detail || (ev.by ? `Recorded by ${ev.by}` : ''),
        ev.by || (ev.source === 'shell' ? 'Exam app' : ev.source === 'extension' ? 'Extension' : 'Exam monitor'),
        extra
      );
    }
    entries.sort((a, b) => new Date(a.date) - new Date(b.date));
    res.json({ timeline: entries });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Bulk CSV import (Stage 2) ----
// The registrar drops a spreadsheet; each row becomes one student. A row failing
// validation is reported back and does not abort the file. Duplicate rows (same
// first+last+phone or Fayda) are skipped, not overwritten. A row whose Student
// ID already exists in this school updates that record instead of duplicating
// it, so the roster exported from the Export screen imports straight back.
// The workflow puts registration in the registrar's hands, so this is
// registrar-only even though the director holds the STUDENTS_IMPORT permission:
// a director reviews from the Students page, they do not enroll.
router.post('/students/import', requireAdmin, admissionsOnly, CSV_IMPORT_UPLOAD, async (req, res) => {
  const { school_id } = req.session;
  const school = await School.findById(school_id).lean();
  if (!school) return res.status(400).json({ error: 'School not found' });
  try {
    if (!req.file) return res.status(400).json({ error: 'No CSV file uploaded.' });
    const text = require('fs').readFileSync(req.file.path, 'utf8');
    const rows = parseCsv(text);
    if (rows.length < 2) return res.status(400).json({ error: 'The file has a header but no data rows.' });
    // Excel/our own export prepends a BOM; trim() removes it, but strip it
    // explicitly so a header cell is never compared with the byte attached.
    const header = rows[0].map((h) => stripBom(String(h || '')).trim());
    // Bulk import is a registration path. It must be blocked for the whole file
    // when no year is active, not used as a loophole around the form guard.
    const importYear = await getRegistrationAcademicYear(school_id);
    if (!importYear) {
      return res.status(409).json({ error: registrationClosedMessage(), code: 'no_current_academic_year' });
    }
    const postedDefaultYear = String(req.body.academicYear || '').trim();
    if (postedDefaultYear && postedDefaultYear !== importYear.name) {
      return res.status(409).json({
        error: `The submitted academic year (${postedDefaultYear}) is not the current year (${importYear.name}).`,
        code: 'stale_academic_year',
        currentAcademicYear: importYear.name
      });
    }
    const defaultGrade = parseInt(req.body.grade);
    const defaultSection = String(req.body.section || 'A').trim();
    const defaultStream = String(req.body.stream || '');
    const defaultYear = String(req.body.academicYear || '');
    const results = { imported: 0, updated: 0, failed: 0, errors: [] };
    for (let r = 1; r < rows.length; r += 1) {
      const row = rows[r];
      if (!row.some((c) => String(c).trim() !== '')) continue;
      const f = mapCsvRowToFields(header, row);
      const rowNo = r + 1;
      try {
        const firstName = String(f.firstName || '').trim();
        const lastName = String(f.lastName || '').trim();
        if (!firstName || !lastName) throw new Error('Missing first or last name.');
        const grade = f.grade ? parseInt(f.grade, 10) : defaultGrade;
        if (!Number.isInteger(grade) || grade < 1 || grade > 12) throw new Error(`Grade must be 1-12 (got "${f.grade || defaultGrade}").`);
        const stream = grade > 10 ? (f.stream || defaultStream || null) : null;
        const phone = String(f.phone || '').trim();
        const guardianPhone = String(f.guardianPhone || '').trim();
        const faydaId = String(f.faydaId || '').trim();

        // A row that carries a Student ID matching an existing record in this
        // school is a correction to that record, not a new enrollment. This is
        // how the system's own students.csv re-imports: names, class placement
        // and year are refreshed in place, reported separately as "updated".
        const providedId = String(f.studentId || '').trim();
        const existing = providedId
          ? await Student.findOne({ schoolId: school_id, studentId: providedId })
          : null;
        if (existing) {
          const patch = { firstName, lastName };
          // Only columns actually present in the file move; a blank cell never
          // wipes what is already on the record.
          if (f.grade) patch.grade = grade;
          if (f.section) patch.section = String(f.section).trim();
          // Stream only moves when the file actually carries one: a legacy
          // record that never had a stream is not forced to invent one here.
          if (f.stream) patch.stream = String(f.stream).trim();
          else if (f.grade && grade <= 10) patch.stream = null;
          // A CSV correction must not move an existing enrollment into another
          // academic year. A legacy record with no year is repaired to current.
          if (!existing.academicYear) patch.academicYear = importYear.name;
          if (f.academicYear && String(f.academicYear).trim() !== importYear.name) {
            throw new Error(`Academic year "${f.academicYear}" is not the current year (${importYear.name}).`);
          }
          if (f.sex) patch.sex = String(f.sex).trim();
          if (f.age) patch.age = parseInt(f.age, 10);
          if (faydaId) patch.faydaId = faydaId;
          if (f.guardianName) patch.guardianName = String(f.guardianName).trim();
          if (guardianPhone) patch.guardianPhone = guardianPhone;
          if (f.guardianEmail) patch.guardianEmail = String(f.guardianEmail).trim();
          const moved = Number.isInteger(patch.grade) && patch.grade !== existing.grade;
          const update = { $set: patch };
          // A grade change is real movement, so it lands on the academic
          // timeline exactly like a manual transfer would.
          if (moved) {
            update.$push = { academicHistory: { type: 'enrollment', toGrade: patch.grade, reason: 'Updated from CSV import', date: new Date() } };
          }
          await Student.updateOne({ _id: existing._id }, update, { runValidators: true });
          const placement = { ...existing.toObject(), ...patch };
          if (placement.academicYear === importYear.name) {
            await ensureStudentEnrollment({
              schoolId: school_id,
              student: placement,
              year: importYear,
              source: 'import',
              notes: 'Refreshed from CSV import.'
            });
          }
          results.updated += 1;
          continue;
        }

        // New enrollments above grade 10 still need a stream; a correction row
        // above only has to be valid in the columns it carries.
        if (grade > 10 && !stream) throw new Error('A stream is required for grades above 10.');

        const dupQuery = { schoolId: school_id, firstName, lastName };
        if (phone) dupQuery.phone = phone;
        if (guardianPhone) dupQuery.guardianPhone = guardianPhone;
        if (faydaId) dupQuery.faydaId = faydaId;
        const hasIdentifier = Boolean(phone || guardianPhone || faydaId);
        const dup = hasIdentifier
          ? await Student.findOne(dupQuery)
          // An ID we do not recognise still has to clear the name check, or a
          // deleted-then-renamed student would slip in as a twin.
          : providedId ? await Student.findOne({ schoolId: school_id, firstName, lastName, grade }) : null;
        if (dup) {
          results.failed += 1;
          results.errors.push({ row: rowNo, message: 'Duplicate: a student with this name and contact already exists.' });
          continue;
        }
        const rowAcademicYear = String(f.academicYear || defaultYear || '').trim();
        if (rowAcademicYear && rowAcademicYear !== importYear.name) {
          throw new Error(`Academic year "${rowAcademicYear}" is not the current year (${importYear.name}).`);
        }
        // Adopt the ID from the file only when nothing here (or anywhere) holds
        // it yet, so a re-import after a deletion keeps the original identifier.
        const adopted = providedId ? !(await Student.exists({ studentId: providedId })) : false;
        const studentId = adopted ? providedId : await generateStudentId(school_id);
        const importedEmail = String(f.email || '').trim();
        const importedStudent = await Student.create({
          schoolId: school_id,
          studentId,
          firstName,
          lastName,
          grade,
          section: String(f.section || defaultSection || 'A').trim(),
          stream,
          academicYear: importYear.name,
          email: importedEmail,
          sex: String(f.sex || 'M').trim(),
          age: f.age ? parseInt(f.age, 10) : null,
          passwordHash: await bcrypt.hash(STUDENT_DEFAULT_PASSWORD, 10),
          mustChangePassword: true,
          faydaId: String(f.faydaId || '').trim(),
          guardianName: String(f.guardianName || '').trim(),
          guardianPhone,
          guardianEmail: String(f.guardianEmail || '').trim(),
          academicHistory: [{ type: 'enrollment', toGrade: grade, reason: 'Bulk import', date: new Date() }],
          statusHistory: [{ status: 'active', reason: 'Imported from CSV', date: new Date(), changedBy: String(req.session.full_name || req.session.username || req.session.admin_id) }],
          isVerified: true
        });
        await ensureStudentEnrollment({
          schoolId: school_id,
          student: importedStudent,
          year: importYear,
          source: 'import',
          notes: 'Created by CSV import.'
        });
        // Every imported row uses the school default password, so tell the ones
        // that supplied an address how to sign in. Fire-and-forget: the import
        // summary should not wait on, or fail because of, the mail server.
        if (importedEmail) {
          sendWelcomeWithCredentials({
            to: importedEmail,
            fullName: `${firstName} ${lastName}`.trim(),
            username: studentId,
            password: STUDENT_DEFAULT_PASSWORD,
            portal: 'Student Portal'
          }).catch((e) => console.error('[admin.js] import welcome email failed:', e.message));
        }
        results.imported += 1;
      } catch (err) {
        results.failed += 1;
        results.errors.push({ row: rowNo, message: err.message || 'Could not import this row.' });
      }
    }
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'student_bulk_import', targetType: 'student', details: { imported: results.imported, updated: results.updated, failed: results.failed } });
    res.json(results);
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/students/:id/marks', requireAdmin, academicDataOnly, async (req, res) => {
  const { school_id } = req.session;
  try {
const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    // A homeroom teacher may only open marks for students in their own class,
    // even if they guess another student's id. Directors and the coordinator see
    // the whole school.
    if (isHomeroomTeacher(req.session)) {
      const allowedPairs = await loadHomeroomClasses(req.session);
      const inClass = allowedPairs.some(p => p.grade === student.grade && p.section === student.section);
      if (!inClass) return res.status(403).json({ error: 'You can only view marks for your assigned class.' });
    }
    const currentYear = await getCurrentAcademicYear(school_id);
    const academicYearParam = req.query.academicYear || student.academicYear || (currentYear ? currentYear.name : '');
    const subjects = await Subject.find({ schoolId: school_id, gradeLevel: student.grade, $or: [{ stream: null }, { stream: student.stream || '' }] });
    const marks = await Mark.find({ schoolId: school_id, studentId: student.studentId });
    // This view spans both semesters, so report auto status per semester.
    const autoBySemester = {};
    await Promise.all([1, 2].map(async (sem) => {
      autoBySemester[sem] = await autoMarkStatus({
        schoolId: school_id,
        grade: student.grade,
        semester: sem,
        academicYear: academicYearParam,
        subjectIds: subjects.map(s => s._id)
      }).catch(() => []);
    }));
    res.json({ student, subjects, marks, autoBySemester });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/students/:id/marks', requireAdmin, marksEditorOnly, async (req, res) => {
  const { school_id } = req.session;
  const { subjectId, semester, academicYear, score } = req.body;
  try {
    const student = await Student.findOne({ _id: req.params.id, schoolId: school_id });
    if (!student) return res.status(404).json({ error: 'Not found' });
    // Homeroom / subject teachers may only edit students within their scope.
    if (isHomeroomTeacher(req.session)) {
      const assigned = await TeacherAssignment.findOne({ schoolId: req.session.school_id, adminId: req.session.admin_id, assignmentType: 'homeroom', gradeLevel: student.grade, section: student.section });
      const ownClass = req.session.homeroom_grade === student.grade && req.session.homeroom_section === student.section;
      if (!assigned && !ownClass) return res.status(403).json({ error: 'You can only enter marks for your assigned class.' });
    }
    const entries = [{
      studentId: student.studentId,
      subjectId,
      semester: semester || 1,
      academicYear: academicYear || ''
    }];
    const previous = await loadPreviousMarks({ schoolId: school_id, entries });

    await setManualMark({
      schoolId: school_id,
      studentId: student.studentId,
      subjectId,
      semester,
      academicYear: academicYear || '',
      score
    });

    // The subject teacher and this class's homeroom teacher are told what moved.
    await publishMarkChanges({ schoolId: school_id, actor: req.session, entries, previous });
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Class List ----------
// Compute a student's overall evaluation average across their subjects, in the
// same way the student-facing report card does (EES-only for grade >= 11 when
// EES subjects exist, otherwise all evaluated subjects). The roster batch path
// uses these exact rules so a class list can never disagree with a report card.
function evaluateStudentAverage(student, subjects, marks) {
  const evaluatedList = subjects.map(subj => {
    const s1 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 1);
    const s2 = marks.find(m => String(m.subjectId) === String(subj._id) && m.semester === 2);
    const v1 = s1 ? s1.score : null;
    const v2 = s2 ? s2.score : null;
    let evaluated = null;
    if (v1 !== null && v2 !== null) evaluated = (v1 + v2) / 2;
    else if (v1 !== null) evaluated = v1;
    else if (v2 !== null) evaluated = v2;
    return { subject: subj, evaluated };
  });

  const recorded = evaluatedList.filter(r => r.evaluated !== null);
  const allRecorded = evaluatedList.length === recorded.length && evaluatedList.length > 0;

  let overallAvg = null;
  if (allRecorded) overallAvg = recorded.reduce((a, r) => a + r.evaluated, 0) / recorded.length;

  const ees = evaluatedList.filter(r => r.subject.isEes);
  let eesAvg = null;
  const allEES = ees.length > 0 && ees.every(r => r.evaluated !== null);
  if (allEES) eesAvg = ees.reduce((a, r) => a + r.evaluated, 0) / ees.length;

  const avg = (student.grade >= 11 && ees.length > 0) ? eesAvg : overallAvg;
  return avg === null ? null : Math.round(avg * 100) / 100;
}

// Batch version for the roster, class list and overview: one subjects query and
// one marks query for the whole school, then the exact same evaluation rules per
// student.
// A student with no subjects, or with any subject still missing a mark, has no
// average — which is what keeps the UI honest about incomplete records.
async function classListAverages(schoolId, students) {
  const result = new Map();
  if (!students.length) return result;

  const studentIds = [...new Set(students.map((s) => s.studentId).filter(Boolean))];
  const [subjects, marks] = await Promise.all([
    Subject.find({ schoolId }).lean(),
    Mark.find({ schoolId, studentId: { $in: studentIds } })
      .select('studentId subjectId semester score')
      .lean()
  ]);

  const marksByStudent = new Map();
  marks.forEach((mark) => {
    if (!marksByStudent.has(mark.studentId)) marksByStudent.set(mark.studentId, []);
    marksByStudent.get(mark.studentId).push(mark);
  });

  const subjectsByGrade = new Map();
  subjects.forEach((subject) => {
    const grade = Number(subject.gradeLevel);
    if (!subjectsByGrade.has(grade)) subjectsByGrade.set(grade, []);
    subjectsByGrade.get(grade).push(subject);
  });

  students.forEach((student) => {
    const grade = Number(student.grade);
    let scoped = subjectsByGrade.get(grade) || [];
    // Mirrors the single-student query: streams only narrow the catalogue in
    // the senior grades, and only when the student actually has a stream.
    if (grade > 10 && student.stream) {
      scoped = scoped.filter((subject) => String(subject.stream || '') === String(student.stream));
    }
    result.set(
      String(student._id),
      evaluateStudentAverage(student, scoped, marksByStudent.get(student.studentId) || [])
    );
  });

  return result;
}

router.get('/class-list', requireAdmin, academicDataOnly, async (req, res) => {
  const { school_id } = req.session;
  const { search, grade, section, sex, stream, year, suspended } = req.query;
  const filter = { schoolId: school_id };
  const and = [];
  const gradeNum = grade ? parseInt(grade) : null;
  let homeroomPairs = null;
  if (isHomeroomTeacher(req.session)) {
    // Scope to every homeroom class assigned to this teacher. Using the stored
    // assignment (not just the session fields) means a teacher whose token
    // predates an assignment change still cannot read another class, and an
    // unassigned teacher sees nothing rather than the whole school.
    homeroomPairs = await loadHomeroomClasses(req.session);
    if (homeroomPairs.length === 0) return res.json({ students: [], metrics: {}, sections: [] });
    and.push({ $or: homeroomPairs.map(p => ({ grade: p.grade, section: p.section })) });
  }
  if (gradeNum) filter.grade = gradeNum;
  if (section) filter.section = section;
  if (sex) filter.sex = sex;
  if (stream) filter.stream = stream;
  if (year) filter.academicYear = year;
  // The teacher roster sends 'true'/'false' status names while older callers
  // used '1'/'0'; accepting both keeps the Active filter from silently
  // returning suspended students as well.
  if (suspended === '1' || suspended === 'true') filter.isSuspended = true;
  else if (suspended === '0' || suspended === 'false') filter.isSuspended = { $ne: true };
  if (search) { const safe = escapeRegex(search); filter.$or = [{ firstName: new RegExp(safe, 'i') }, { lastName: new RegExp(safe, 'i') }, { studentId: new RegExp(safe, 'i') }]; }
  if (and.length) filter.$and = and;
  try {
    const students = await Student.find(filter).sort({ grade: 1, section: 1 }).select(SENSITIVE_EXCLUDE);

    // Existing distinct sections for the section dropdown. For a homeroom
    // teacher, only the sections they are actually assigned to are offered.
    const sections = homeroomPairs
      ? [...new Set(homeroomPairs.filter(p => !gradeNum || p.grade === gradeNum).map(p => p.section))].sort()
      : await Student.distinct('section', { schoolId: school_id, grade: gradeNum || { $ne: null } });

    // Batch the averages in one subjects + one marks query. The previous
    // per-student loop ran two queries per row and made every roster load
    // scale with the school's size; the shared batch path uses the exact same
    // evaluation rules so a roster can never disagree with the report card.
    const averages = await classListAverages(school_id, students);
    const withAvg = students.map((student) => ({
      student,
      avg: averages.get(String(student._id)) ?? null
    }));

    const groupKey = (s) => `${s.grade}|${s.section}`;
    const groups = {};
    withAvg.forEach(w => {
      const k = groupKey(w.student);
      (groups[k] = groups[k] || []).push(w);
    });
    Object.values(groups).forEach(g => {
      const ranked = g.filter(x => x.avg !== null).sort((a, b) => b.avg - a.avg);
      ranked.forEach((x, i) => { x.rank = i + 1; });
      g.forEach(x => { if (x.rank === undefined) x.rank = null; });
    });

    res.json({ students: withAvg.map(w => w.student), metrics: Object.fromEntries(Object.entries(groups).map(([k, g]) => [k, g.map(x => ({ studentId: x.student.studentId, avg: x.avg, rank: x.rank }))])), sections });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Marks Entry ----------
// Sheet endpoint: returns the class roster + subjects for a spreadsheet grid.
// Homeroom teachers can only view their own class(es); directors see all.
async function loadSubjectAssignments(session) {
  const assigns = await TeacherAssignment.find({ schoolId: session.school_id, adminId: session.admin_id, assignmentType: 'subject' }).select('subjectId');
  return assigns.map(a => String(a.subjectId)).filter(Boolean);
}

async function loadHomeroomClasses(session) {
  const assigns = await TeacherAssignment.find({ schoolId: session.school_id, adminId: session.admin_id, assignmentType: 'homeroom' }).select('gradeLevel section');
  const classes = new Set();
  if (session.homeroom_grade && session.homeroom_section) {
    classes.add(`${session.homeroom_grade}|${session.homeroom_section}`);
  }
  assigns.forEach(a => classes.add(`${a.gradeLevel}|${a.section}`));
  return [...classes].map(c => { const [g, s] = c.split('|'); return { grade: parseInt(g), section: s }; });
}

router.get('/marks-entry/sheet', requireAdmin, academicDataOnly, async (req, res) => {
  const { school_id } = req.session;
  const { grade, section, semester, academicYear } = req.query;
  try {
    let gradeFilter = grade ? parseInt(grade) : null;
    let sectionFilter = section || null;
    // An absent `stream` means "infer it from the class"; an explicitly empty
    // one means the general (no-stream) class. Keeping the two apart is what
    // lets a section that offers both a general and a streamed class load the
    // right roster instead of silently falling back to the first row.
    const hasStreamParam = Object.prototype.hasOwnProperty.call(req.query, 'stream');
    const streamFilter = hasStreamParam ? String(req.query.stream || '') : null;

    const isHroom = isHomeroomTeacher(req.session);
    const isSubj = isSubjectTeacher(req.session);
    const subjectIds = isSubj ? await loadSubjectAssignments(req.session) : [];

    // The class catalogue is what the grid uses to group students by grade and
    // section. It is returned even before a class is chosen so the picker never
    // has to guess at grades from an empty roster.
    const classRows = await Student.aggregate([
      { $match: { schoolId: new mongoose.Types.ObjectId(String(school_id)) } },
      {
        $group: {
          _id: { grade: '$grade', section: '$section', stream: '$stream' },
          studentCount: { $sum: 1 }
        }
      },
      { $sort: { '_id.grade': 1, '_id.section': 1, '_id.stream': 1 } }
    ]);
    let classOptions = classRows
      .filter((row) => row._id.grade !== null && row._id.grade !== undefined)
      .map((row) => ({
        grade: Number(row._id.grade),
        section: row._id.section || '',
        stream: row._id.stream || '',
        studentCount: row.studentCount || 0
      }));

    // Homeroom teachers (homeroom primary role): constrain to assigned class(es).
    let allowedPairs = null;
    if (isHroom) {
      allowedPairs = await loadHomeroomClasses(req.session);
      const allowedKeys = new Set(allowedPairs.map(a => `${a.grade}|${a.section}`));
      classOptions = classOptions.filter((row) => allowedKeys.has(`${row.grade}|${row.section}`));
      if (allowedPairs.length === 0) {
        return res.json({ students: [], subjects: [], allowedClasses: [], classOptions, requireSelection: true });
      }
      if (allowedPairs.length > 1) {
        if (!gradeFilter || !sectionFilter) {
          return res.json({ students: [], subjects: [], allowedClasses: allowedPairs, classOptions, requireSelection: true });
        }
        const match = allowedPairs.some(a => a.grade === gradeFilter && a.section === sectionFilter);
        if (!match) return res.status(403).json({ error: 'You can only enter marks for your assigned class.' });
      } else {
        gradeFilter = allowedPairs[0].grade;
        sectionFilter = allowedPairs[0].section;
      }
    }

    // A grade and section are required before marks load. This keeps the
    // subject columns scoped to the selected grade instead of mixing every
    // grade's subjects into one sheet.
    if (!gradeFilter || !sectionFilter) {
      return res.json({
        students: [],
        subjects: [],
        marks: {},
        autoStatus: [],
        allowedClasses: allowedPairs || [],
        classOptions,
        requireSelection: true
      });
    }

    // A section can hold more than one class when streams split it (for example
    // 11-A Natural Science and 11-A Social Science). Never default to one of
    // them: the caller has to say which stream before a sheet is opened.
    const classMatches = classOptions.filter((row) => (
      row.grade === gradeFilter && String(row.section) === String(sectionFilter)
    ));
    if (!classMatches.length) {
      return res.json({
        students: [],
        subjects: [],
        marks: {},
        autoStatus: [],
        allowedClasses: allowedPairs || [],
        classOptions,
        requireSelection: true
      });
    }
    const streamChoices = [...new Set(classMatches.map((row) => row.stream || ''))];
    let effectiveStream = '';
    if (streamFilter !== null) {
      const match = classMatches.find(
        (row) => String(row.stream || '').toLowerCase() === streamFilter.toLowerCase()
      );
      if (!match) return res.status(400).json({ error: 'That stream is not offered in this class.' });
      effectiveStream = match.stream || '';
    } else if (streamChoices.length === 1) {
      effectiveStream = streamChoices[0];
    } else {
      return res.json({
        students: [],
        subjects: [],
        marks: {},
        autoStatus: [],
        allowedClasses: allowedPairs || [],
        classOptions,
        requireSelection: true
      });
    }

    const studentFilter = { schoolId: school_id, grade: gradeFilter, section: sectionFilter };
    if (effectiveStream) studentFilter.stream = effectiveStream;

    const students = await Student.find(studentFilter).sort({ studentId: 1 }).select(SENSITIVE_EXCLUDE);
    // General subjects apply to every class; streamed subjects only to their
    // own stream. The old filter skipped this entirely when the class had no
    // stream, which pulled every stream's subjects into a general class.
    const subjectFilter = { schoolId: school_id, gradeLevel: gradeFilter };
    subjectFilter.$or = [{ stream: '' }, { stream: null }];
    if (effectiveStream) {
      subjectFilter.$or.push({
        stream: { $regex: `^${escapeRegex(effectiveStream)}$`, $options: 'i' }
      });
    }
    // Subject teachers only see/enter their assigned subjects, but a homeroom
    // teacher with subject assignments sees all subjects within their class.
    if (isSubj && !isHroom) subjectFilter._id = { $in: subjectIds.length ? subjectIds : ['000000000000000000000000'] };
    const subjects = await Subject.find(subjectFilter).sort({ name: 1 });

    // Existing marks for prefill, plus their provenance so the grid can show
    // which cells were calculated from exams rather than typed by a teacher.
    const marks = await Mark.find({
      schoolId: school_id,
      studentId: { $in: students.map(s => s.studentId) },
      subjectId: { $in: subjects.map(s => s._id) },
      semester: semester ? parseInt(semester) : 1,
      academicYear: academicYear || ''
    });
    const marksMap = {};
    marks.forEach(m => {
      marksMap[`${m.studentId}|${m.subjectId}`] = {
        score: m.score,
        manualScore: m.manualScore,
        examScore: m.examScore,
        scoreSource: m.scoreSource || 'none',
        examContributors: m.examContributors || []
      };
    });

    // Which subjects for this class auto-calculate their marks from exams.
    let autoStatus = [];
    if (gradeFilter) {
      try {
autoStatus = await autoMarkStatus({
          schoolId: school_id,
          grade: gradeFilter,
          semester: semester ? parseInt(semester) : 1,
          academicYear: academicYear || '',
          subjectIds: subjects.map(s => s._id)
        });
      } catch (e) {
        console.error('[admin.js] auto mark status', e);
      }
    }

    res.json({
      students,
      subjects,
      marks: marksMap,
      autoStatus,
      allowedClasses: allowedPairs || [{ grade: gradeFilter, section: sectionFilter }],
      classOptions,
      requireSelection: false
    });
  } catch (err) {
    console.error('[admin.js] sheet error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Batch save for the spreadsheet grid: rows = [{studentId, marks:{subjectId:score}}]
router.post('/marks-entry/batch', requireAdmin, marksEditorOnly, async (req, res) => {
  const { school_id } = req.session;
  const { grade, section, semester, academicYear, rows } = req.body;
  try {
    if (!rows || rows.length === 0) return res.status(400).json({ error: 'No rows to save.' });
    const academicYearFinal = academicYear || '';

    const isHroom = isHomeroomTeacher(req.session);
    const isSubj = isSubjectTeacher(req.session);

    // Homeroom teacher constraint: must be entering in their assigned class.
    let homeroomAllowed = false;
    if (isHroom) {
      const allowed = await loadHomeroomClasses(req.session);
      if (allowed.some(a => a.grade === grade && a.section === section)) homeroomAllowed = true;
      else return res.status(403).json({ error: 'You can only enter marks for your assigned class.' });
    }

    // Subject teacher / dual-role: may only enter marks for their assigned subjects.
    // Homeroom teachers entering their own class may enter ALL subjects.
    let subjectIds = null;
    if (isSubj) subjectIds = await loadSubjectAssignments(req.session);

    let saved = 0;
    const ops = [];
    const entries = [];
    for (const row of rows || []) {
      if (!row.studentId || !row.marks) continue;
      const student = await Student.findOne({ schoolId: school_id, studentId: row.studentId, grade, section });
      if (!student) continue;
      for (const [subjectId, rawScore] of Object.entries(row.marks)) {
        if (rawScore === '' || rawScore === null || rawScore === undefined) continue;
        // Subject teachers may only save their own subjects unless this is their
        // homeroom class (all subjects allowed).
        if (isSubj && !homeroomAllowed && subjectIds && !subjectIds.includes(String(subjectId))) continue;
        const score = Math.min(100, Math.max(0, parseFloat(rawScore)));
        if (isNaN(score)) continue;
        ops.push({
          updateOne: {
            filter: { schoolId: school_id, studentId: row.studentId, subjectId, semester: parseInt(semester), academicYear: academicYearFinal },
            // manualScore is what the teacher typed; score is derived from it by
            // resolveScore so the exam fallback is preserved underneath.
            update: {
              $set: {
                manualScore: score, score, scoreSource: 'manual',
                schoolId: school_id, studentId: row.studentId, subjectId,
                semester: parseInt(semester), academicYear: academicYearFinal
              }
            },
            upsert: true
          }
        });
        saved++;
        entries.push({
          studentId: row.studentId,
          subjectId,
          semester: parseInt(semester),
          academicYear: academicYearFinal
        });
      }
    }
    if (ops.length > 0) {
      const previous = await loadPreviousMarks({ schoolId: school_id, entries });
      await Mark.bulkWrite(ops);
      // One notification per responsible teacher summarising the whole grid save.
      await publishMarkChanges({ schoolId: school_id, actor: req.session, entries, previous });
    }
    res.json({ saved });
  } catch (err) {
    console.error('[admin.js] batch marks error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/marks-entry', requireAdmin, marksEditorOnly, async (req, res) => {
  const { school_id } = req.session;
  const { grade, section, subjectId, semester, academicYear, rows } = req.body;
  try {
    if (!subjectId) return res.status(400).json({ error: 'Subject required.' });
    const isHroom = isHomeroomTeacher(req.session);
    const isSubj = isSubjectTeacher(req.session);

    // Subject teachers (non-homeroom role) may only enter marks for their own subjects.
    if (isSubj && !isHroom) {
      const subjectIds = await loadSubjectAssignments(req.session);
      if (!subjectIds.includes(String(subjectId))) {
        return res.status(403).json({ error: 'You can only enter marks for subjects assigned to you.' });
      }
    }
    // Homeroom teachers can only enter their own class.
    const homeroomClasses = isHroom ? await loadHomeroomClasses(req.session) : null;
    if (isHroom && !homeroomClasses.some(a => a.grade === grade && a.section === section)) {
      return res.status(403).json({ error: 'You can only enter marks for your assigned class.' });
    }

    // Validate every row before touching the database, so the before/after snapshot
    // used for notifications reflects the state before this save.
    const writes = [];
    for (const row of rows || []) {
      if (!row.studentId || row.score === undefined || row.score === null || row.score === '') continue;
      if (isHroom) {
        const student = await Student.findOne({ schoolId: school_id, studentId: row.studentId });
        if (!student || !homeroomClasses.some(a => a.grade === student.grade && a.section === student.section)) continue;
      }
      const score = Math.min(100, Math.max(0, parseFloat(row.score)));
      // A non-numeric score parses to NaN; Math.max/min keep it NaN and Mongo
      // would store it, poisoning every average it touches. Skip it like the
      // batch route does.
      if (Number.isNaN(score)) continue;
      writes.push({ studentId: row.studentId, score });
    }

    const entries = writes.map(w => ({
      studentId: w.studentId,
      subjectId,
      semester: parseInt(semester),
      academicYear: academicYear || ''
    }));
    const previous = await loadPreviousMarks({ schoolId: school_id, entries });

    for (const w of writes) {
      await Mark.findOneAndUpdate(
        { schoolId: school_id, studentId: w.studentId, subjectId, semester: parseInt(semester), academicYear: academicYear || '' },
        { $set: { manualScore: w.score, score: w.score, scoreSource: 'manual' } },
        { upsert: true, returnDocument: 'after' }
      );
    }

    await publishMarkChanges({ schoolId: school_id, actor: req.session, entries, previous });
    res.json({ saved: writes.length });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Marks CSV import ----
// Reads back the sheet exported from Export Data (or any CSV with the same
// columns). Each row names its own student, subject, semester and year, so the
// file carries everything the write needs. The rules mirror the grid above:
// directors and registrars never write marks, homeroom teachers only their
// class, subject teachers only their subjects — and a score the export flags as
// exam-calculated is skipped rather than frozen into a manual mark.
router.post('/marks/import', requireAdmin, marksEditorOnly, CSV_IMPORT_UPLOAD, async (req, res) => {
  const { school_id } = req.session;
  try {
    if (!req.file) return res.status(400).json({ error: 'No CSV file uploaded.' });
    const text = require('fs').readFileSync(req.file.path, 'utf8');
    const rows = parseCsv(text);
    if (rows.length < 2) return res.status(400).json({ error: 'The file has a header but no data rows.' });
    const header = rows[0].map((h) => stripBom(String(h || '')).trim());
    const defaultSemester = parseInt(req.body.semester, 10);
    const defaultYear = String(req.body.academicYear || '');

    const isHroom = isHomeroomTeacher(req.session);
    const isSubj = isSubjectTeacher(req.session);
    const homeroomClasses = isHroom ? await loadHomeroomClasses(req.session) : null;
    if (isHroom && (!homeroomClasses || homeroomClasses.length === 0)) {
      return res.status(403).json({ error: 'You can only import marks for your assigned class.' });
    }
    const subjectIds = isSubj && !isHroom ? await loadSubjectAssignments(req.session) : null;

    const results = { imported: 0, updated: 0, skipped: 0, failed: 0, errors: [], notes: [] };
    const studentCache = new Map();
    const subjectCache = new Map();
    const ops = [];
    const entries = [];

    for (let r = 1; r < rows.length; r += 1) {
      const row = rows[r];
      if (!row.some((c) => String(c).trim() !== '')) continue;
      const f = mapCsvRowToFields(header, row);
      const rowNo = r + 1;
      try {
        const rawStudentId = String(f.studentId || '').trim();
        if (!rawStudentId) throw new Error('Missing Student ID.');
        let student = studentCache.get(rawStudentId);
        if (student === undefined) {
          student = await Student.findOne({ schoolId: school_id, studentId: rawStudentId });
          studentCache.set(rawStudentId, student);
        }
        if (!student) throw new Error(`Student "${rawStudentId}" was not found in this school.`);
        if (isHroom && !homeroomClasses.some((a) => a.grade === student.grade && a.section === student.section)) {
          results.skipped += 1;
          results.notes.push({ row: rowNo, message: 'Skipped: this student is outside your assigned class.' });
          continue;
        }

        const semester = f.semester ? parseInt(f.semester, 10) : defaultSemester;
        if (semester !== 1 && semester !== 2) {
          throw new Error(`Semester must be 1 or 2 (got "${f.semester || defaultSemester || ''}").`);
        }
        const academicYear = f.academicYear || defaultYear || '';

        const subjectName = String(f.subject || '').trim();
        if (!subjectName) throw new Error('Missing Subject.');
        const subjectGrade = f.grade ? parseInt(f.grade, 10) : student.grade;
        const cacheKey = `${subjectName}|${subjectGrade}`;
        let subject = subjectCache.get(cacheKey);
        if (subject === undefined) {
          subject = null;
          const candidates = await Subject.find({ schoolId: school_id, name: subjectName, gradeLevel: subjectGrade });
          if (candidates.length === 1) {
            subject = candidates[0];
          } else if (candidates.length > 1) {
            // One school can teach the same subject per stream; the student's
            // stream decides, and an ambiguous match is refused, never guessed.
            const byStream = student.stream ? candidates.filter((c) => (c.stream || null) === student.stream) : [];
            const unstreamed = candidates.filter((c) => !c.stream);
            subject = byStream[0] || (unstreamed.length === 1 ? unstreamed[0] : null);
          }
          subjectCache.set(cacheKey, subject);
        }
        if (!subject) throw new Error(`Subject "${subjectName}" was not found for grade ${subjectGrade}.`);
        // A homeroom teacher of the class may enter every subject in it, so the
        // subject-assignment check only binds a pure subject teacher.
        if (subjectIds && !subjectIds.includes(String(subject._id))) {
          results.skipped += 1;
          results.notes.push({ row: rowNo, message: 'Skipped: this subject is not assigned to you.' });
          continue;
        }

        const source = String(f.source || '').trim().toLowerCase();
        if (source && source !== 'manual') {
          results.skipped += 1;
          results.notes.push({ row: rowNo, message: 'Skipped: this score is calculated from exams, so it stays as it is.' });
          continue;
        }
        const score = parseFloat(f.score);
        if (Number.isNaN(score) || score < 0 || score > 100) {
          throw new Error(`Score must be a number from 0 to 100 (got "${f.score == null ? '' : f.score}").`);
        }

        const entry = { studentId: rawStudentId, subjectId: subject._id, semester, academicYear };
        entries.push(entry);
        ops.push({
          updateOne: {
            filter: { schoolId: school_id, ...entry },
            // Same shape as the grid save: manualScore is what the file carried,
            // score is derived from it by resolveScore.
            update: {
              $set: {
                manualScore: score, score, scoreSource: 'manual',
                schoolId: school_id, ...entry
              }
            },
            upsert: true
          }
        });
      } catch (err) {
        results.failed += 1;
        results.errors.push({ row: rowNo, message: err.message || 'Could not import this row.' });
      }
    }

    if (ops.length > 0) {
      const previous = await loadPreviousMarks({ schoolId: school_id, entries });
      // Count created vs updated ourselves: which rows already existed is
      // decided before the write, and mongoose versions differ in how (or
      // whether) they expose the driver's bulkWrite result.
      const keyOf = (e) => `${e.studentId}|${String(e.subjectId)}|${e.semester}|${e.academicYear}`;
      const opKeys = ops.map((o) => keyOf(o.updateOne.filter));
      const already = await Mark.find(
        { schoolId: school_id, studentId: { $in: [...new Set(entries.map((e) => e.studentId))] } },
        { studentId: 1, subjectId: 1, semester: 1, academicYear: 1 }
      ).lean();
      const existingKeys = new Set(already.map(keyOf));
      results.updated = opKeys.filter((k) => existingKeys.has(k)).length;
      results.imported = ops.length - results.updated;
      await Mark.bulkWrite(ops);
      // One notification per responsible teacher summarising the whole file,
      // exactly like a grid save.
      await publishMarkChanges({ schoolId: school_id, actor: req.session, entries, previous });
    }
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'mark_bulk_import', targetType: 'mark', details: { imported: results.imported, updated: results.updated, skipped: results.skipped, failed: results.failed } });
    res.json(results);
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Subjects ----------
// The subject centre is shared by the director's executive view and the
// academic coordinator's workspace. Both read the same Subject collection; the
// caller's role only changes whether the write controls are offered.
function sendSubjectError(req, res, err) {
  if (err && err.status) {
    return res.status(err.status).json({ error: err.message, ...err.extra });
  }
  console.error('[admin.js]', req.method, req.originalUrl, err);
  return res.status(500).json({ error: 'Server error' });
}

router.get('/subjects', requireAdmin, async (req, res) => {
  try {
    const data = await subjectCenter.listSubjects({
      schoolId: req.session.school_id,
      query: req.query,
      canEdit: isAcademic(req.session)
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

// Grade/stream matrix for the curriculum view. Kept separate from the paginated
// directory so changing a directory filter never hides part of the structure.
router.get('/subjects/matrix', requireAdmin, async (req, res) => {
  try {
    const data = await subjectCenter.getSubjectMatrix({
      schoolId: req.session.school_id,
      canEdit: isAcademic(req.session)
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

// Export the currently filtered catalogue. The page deliberately ignores its
// current pagination here: "export" means every row that matches the filters,
// not only the page the user happens to be looking at.
router.get('/subjects/export', requireAdmin, requirePermission(PERMISSIONS.REPORTS_EXPORT), async (req, res) => {
  try {
    const csv = await subjectCenter.subjectsCsv({
      schoolId: req.session.school_id,
      query: req.query
    });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="subjects-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

router.get('/subjects/:id', requireAdmin, async (req, res) => {
  try {
    const data = await subjectCenter.getSubjectDetails({
      schoolId: req.session.school_id,
      subjectId: req.params.id,
      canEdit: isAcademic(req.session)
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

// The subject list that powers the AI question generator. Teachers write exam
// questions only for subjects assigned to them, so this endpoint narrows the
// list to their assignments -- that stops the "Biology" ambiguity when the same
// teacher takes Grade 10 and Grade 11. Each subject keeps its own grade level
// (and stream), so the picker can label them "Biology -- Grade 10/11". Academic
// leadership, the director and a flagged higher exam creator may pick from the
// whole catalogue.
router.get('/my-subjects', requireAdmin, async (req, res) => {
  const { school_id, admin_id } = req.session;
  try {
    if (isAcademic(req.session) || isDirector(req.session) || req.session.higherExamCreator === true) {
      return res.json({ subjects: await Subject.find({ schoolId: school_id }).lean() });
    }
    const assigns = await TeacherAssignment.find({
      schoolId: school_id, adminId: admin_id, assignmentType: 'subject'
    }).select('subjectId').lean();
    const ids = [...new Set(assigns.map(a => String(a.subjectId)).filter(Boolean))];
    const subjects = ids.length
      ? await Subject.find({ schoolId: school_id, _id: { $in: ids } }).lean()
      : [];
    res.json({ subjects });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Manual recalculation for one student's subject. Useful after exams are
// released or corrected without a fresh submission.
router.post('/marks/recalculate', requireAdmin, academicDataOnly, async (req, res) => {
  const { school_id } = req.session;
  const { studentId, subjectId, semester, academicYear } = req.body;
  try {
    if (!studentId || !subjectId) return res.status(400).json({ error: 'studentId and subjectId are required.' });
    const mark = await syncExamMark({
      schoolId: school_id,
      studentId,
      subjectId,
      semester: semester || 1,
      academicYear: academicYear || ''
    });
    res.json({
      score: mark ? mark.score : null,
      scoreSource: mark ? mark.scoreSource : 'none',
      examScore: mark ? mark.examScore : null,
      manualScore: mark ? mark.manualScore : null,
      contributors: mark ? (mark.examContributors || []) : []
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/subjects', requireAdmin, academicLeadershipOnly, async (req, res) => {
  try {
    const data = await subjectCenter.createSubject({
      schoolId: req.session.school_id,
      body: req.body,
      actor: { adminId: req.session.admin_id }
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

router.post('/subjects/bulk-ees', requireAdmin, academicLeadershipOnly, async (req, res) => {
  try {
    const data = await subjectCenter.bulkSetEes({
      schoolId: req.session.school_id,
      ids: req.body?.ids,
      isEes: req.body?.isEes,
      actor: { adminId: req.session.admin_id }
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

router.put('/subjects/:id', requireAdmin, academicLeadershipOnly, async (req, res) => {
  try {
    const data = await subjectCenter.updateSubject({
      schoolId: req.session.school_id,
      subjectId: req.params.id,
      body: req.body,
      actor: { adminId: req.session.admin_id }
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

router.delete('/subjects/:id', requireAdmin, academicLeadershipOnly, async (req, res) => {
  try {
    const data = await subjectCenter.deleteSubject({
      schoolId: req.session.school_id,
      subjectId: req.params.id,
      actor: { adminId: req.session.admin_id }
    });
    res.json(data);
  } catch (err) {
    sendSubjectError(req, res, err);
  }
});

// ---------- Teachers ----------
// The staff directory behind "School Workers" (item 10): search by name, role
// or department, and filter by the director-defined category. The categories
// ride along so the page can group people into sections without a second call.
router.get('/teachers', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const { q, category } = req.query;
    const filter = { schoolId: req.session.school_id };
    if (q) {
      const safe = String(q).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$or = [
        { fullName: new RegExp(safe, 'i') },
        { username: new RegExp(safe, 'i') },
        { department: new RegExp(safe, 'i') },
        { role: new RegExp(safe, 'i') }
      ];
    }
    if (category === 'none') filter.categoryId = null;
    else if (category) filter.categoryId = category;

    const [admins, assignments, categories, departments] = await Promise.all([
      Admin.find(filter).sort({ fullName: 1 }).select(SENSITIVE_EXCLUDE),
      TeacherAssignment.find({ schoolId: req.session.school_id })
        .populate('subjectId', 'name gradeLevel stream'),
      StaffCategory.find({ schoolId: req.session.school_id }).sort({ name: 1 }),
      Admin.distinct('department', {
        schoolId: req.session.school_id,
        department: { $nin: [null, ''] }
      })
    ]);
    res.json({
      teachers: admins,
      assignments,
      categories,
      departments: [...new Set(departments.map((d) => String(d || '').trim()).filter(Boolean))]
        .sort((a, b) => a.localeCompare(b))
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// One worker's profile (item 10): the account, its category and assignments,
// plus the audit entries that name this person — either as the actor or as the
// target — so a director can see what changed without opening the activity log.
router.get('/teachers/:id', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const { id } = req.params;
    if (!/^[a-f0-9]{24}$/i.test(String(id))) return res.status(404).json({ error: 'Not found' });
    const teacher = await Admin.findOne({ _id: id, schoolId: req.session.school_id }).select(SENSITIVE_EXCLUDE);
    if (!teacher) return res.status(404).json({ error: 'Not found' });

    const [assignments, category, audit, referenceCounts] = await Promise.all([
      TeacherAssignment.find({ adminId: teacher._id, schoolId: req.session.school_id })
        .populate('subjectId', 'name gradeLevel stream'),
      teacher.categoryId ? StaffCategory.findOne({ _id: teacher.categoryId, schoolId: req.session.school_id }) : null,
      AuditLog.find({
        schoolId: req.session.school_id,
        $or: [{ targetId: String(teacher._id) }, { actorId: String(teacher._id) }]
      }).sort({ createdAt: -1 }).limit(40),
      (async () => {
        const [exams, questionBank, practiceQuizzes, examSchedules, classes, departments, homeroomHistory, schoolDirector] = await Promise.all([
          Exam.countDocuments({ schoolId: req.session.school_id, createdBy: teacher._id }),
          QuestionBank.countDocuments({ schoolId: req.session.school_id, createdBy: teacher._id }),
          PracticeQuizAssignment.countDocuments({ schoolId: req.session.school_id, createdBy: teacher._id }),
          ExamSchedule.countDocuments({ schoolId: req.session.school_id, createdBy: teacher._id }),
          Class.countDocuments({ schoolId: req.session.school_id, homeroomTeacherId: teacher._id }),
          Department.countDocuments({ schoolId: req.session.school_id, headId: teacher._id }),
          HomeroomAssignment.countDocuments({ schoolId: req.session.school_id, adminId: teacher._id }),
          School.countDocuments({ _id: req.session.school_id, directorAdminId: teacher._id })
        ]);
        return {
          exams, questionBank, practiceQuizzes, examSchedules, classes, departments, homeroomHistory, schoolDirector,
          total: exams + questionBank + practiceQuizzes + examSchedules + classes + departments + homeroomHistory + schoolDirector
        };
      })()
    ]);
    res.json({ teacher, assignments, category, audit, references: referenceCounts });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/teachers', requireAdmin, staffManagementOnly, async (req, res) => {
  const { username, fullName, email, password, role, homeroomGrade, homeroomSection, assignments, department, categoryId, higherExamCreator } = req.body;
  try {
    const cleanUsername = String(username || '').trim();
    const cleanFullName = String(fullName || '').trim();
    if (cleanUsername.length < 3 || cleanUsername.length > 40) {
      return res.status(400).json({ error: 'Username must be between 3 and 40 characters.' });
    }
    if (!cleanFullName || cleanFullName.length > 120) {
      return res.status(400).json({ error: 'A full name is required (120 characters max).' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (!isDirector(req.session) && !TEACHER_ONLY_STAFF_ROLES.includes(role)) {
      return res.status(403).json({ error: 'The academic coordinator registers teachers only. Academics, registrars and directors are created by the director.' });
    }
    if (!isDirector(req.session) && higherExamCreator) {
      return res.status(403).json({ error: 'Only the director can grant the higher exam creator flag.' });
    }
    const dup = await Admin.findOne({ schoolId: req.session.school_id, username: cleanUsername });
    if (dup) return res.status(400).json({ error: 'Username already exists in this school.' });
    if (!CREATABLE_STAFF_ROLES.includes(role)) {
      return res.status(400).json({
        error: role === 'admin'
          ? 'Directors are created by the platform owner, not from the staff screen.'
          : 'Invalid role.'
      });
    }
    // A category must belong to this school, or a crafted id would file the
    // worker under another school's label.
    let category = null;
    if (categoryId) {
      if (!mongoose.Types.ObjectId.isValid(String(categoryId))) {
        return res.status(400).json({ error: 'Unknown staff category.' });
      }
      category = await StaffCategory.findOne({ _id: categoryId, schoolId: req.session.school_id });
      if (!category) return res.status(400).json({ error: 'Unknown staff category.' });
      if (restrictedGrantsForNewMember(category).length) {
        return res.status(400).json({
          error: 'This category contains restricted legacy access and cannot be assigned to new members. Remove the restricted grants first.',
          code: 'restricted_category_assignment'
        });
      }
    }
    const admin = await Admin.create({
      schoolId: req.session.school_id,
      username: cleanUsername,
      fullName: cleanFullName,
      email: String(email || '').trim(),
      passwordHash: await bcrypt.hash(password, 10),
      role,
      higherExamCreator: isDirector(req.session) && higherExamCreator === true,
      department: typeof department === 'string' ? department.trim().slice(0, 80) : '',
      categoryId: category ? category._id : null,
      homeroomGrade: role === 'homeroom_teacher' ? (homeroomGrade || null) : null,
      homeroomSection: role === 'homeroom_teacher' ? (homeroomSection || null) : null
    });

    // Teaching assignments belong to teaching roles. A registrar or cafeteria
    // account must not end up carrying a subject row from a crafted payload.
    if (TEACHER_ONLY_STAFF_ROLES.includes(role)) {
      for (const a of assignments || []) {
        if (a.assignmentType === 'subject' && a.subjectId) {
          await TeacherAssignment.create({ adminId: admin._id, schoolId: req.session.school_id, assignmentType: 'subject', subjectId: a.subjectId });
        } else if (a.assignmentType === 'homeroom') {
          await TeacherAssignment.create({ adminId: admin._id, schoolId: req.session.school_id, assignmentType: 'homeroom', gradeLevel: a.gradeLevel, section: a.section });
        }
      }
    }

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'teacher_create', targetType: 'admin', targetId: String(admin._id),
      details: { role, department: admin.department, category: category ? category.name : '' }
    });

    // Email the new staff member their sign-in details when an address was
    // given. Fire-and-forget so a mail outage cannot fail the account creation.
    if (admin.email) {
      const portalName = role === 'admin' || role === 'director'
        ? 'Director Portal'
        : role === 'registrar'
          ? 'Registrar Portal'
          : role === 'academics'
            ? 'Academics Portal'
            : role === 'cafeteria_manager'
              ? 'Cafeteria Portal'
              : 'Staff/Teacher Portal';
      sendWelcomeWithCredentials({
        to: admin.email,
        fullName: admin.fullName,
        username: admin.username,
        password: String(password || ''),
        portal: portalName
      }).catch((e) => console.error('[admin.js] staff welcome email failed:', e.message));
    }
    res.json({ teacher: safeStaffAccount(admin) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/teachers/:id', requireAdmin, staffManagementOnly, async (req, res) => {
  const { fullName, role, homeroomGrade, homeroomSection, assignments, department, categoryId, higherExamCreator } = req.body;
  // Staff passwords are never editable from school management — not even by the
  // director. Workers change their own password from Account Security.
  if (Object.prototype.hasOwnProperty.call(req.body, 'password')) {
    return res.status(400).json({
      error: 'Staff passwords cannot be changed from staff management. Staff members change their own password from Account Security.'
    });
  }
  try {
    const admin = await Admin.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!admin) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session)) {
      // An academic manages teachers and nothing else: no role changes, no
      // higher-exam flag, and no edits aimed at a leadership account.
      if (role) return res.status(403).json({ error: 'Only the director can change a staff role.' });
      if (higherExamCreator !== undefined) {
        return res.status(403).json({ error: 'Only the director can grant the higher exam creator flag.' });
      }
      if (!TEACHER_ONLY_STAFF_ROLES.includes(admin.role)) {
        return res.status(403).json({ error: 'The academic coordinator can only manage teacher accounts.' });
      }
    }
    // Snapshot the fields this edit can touch so the audit entry records what
    // actually changed, not just that a save happened.
    const before = {
      fullName: admin.fullName, role: admin.role, department: admin.department || '',
      categoryId: admin.categoryId ? String(admin.categoryId) : '',
      higherExamCreator: !!admin.higherExamCreator
    };
    let membershipCategory = null;
    if (fullName) admin.fullName = fullName;
    if (department !== undefined) admin.department = String(department).trim().slice(0, 80);
    if (higherExamCreator !== undefined) admin.higherExamCreator = higherExamCreator === true;
    if (categoryId !== undefined) {
      if (categoryId) {
        if (!mongoose.Types.ObjectId.isValid(String(categoryId))) {
          return res.status(400).json({ error: 'Unknown staff category.' });
        }
        const category = await StaffCategory.findOne({ _id: categoryId, schoolId: req.session.school_id });
        if (!category) return res.status(400).json({ error: 'Unknown staff category.' });
        const restricted = restrictedGrantsForNewMember(category, admin.categoryId);
        if (restricted.length) {
          return res.status(400).json({
            error: 'This category contains restricted legacy access and cannot be assigned to new members. Remove the restricted grants first.',
            code: 'restricted_category_assignment',
            permissions: restricted
          });
        }
        // This route can edit the director's own account. Do not let it become a
        // side door around the category membership self-escalation guard.
        if (
          String(admin._id) === String(req.session.admin_id)
          && (category.permissions || []).length
        ) {
          return res.status(400).json({
            error: 'You cannot add your own account to a category that grants additional access.'
          });
        }
        admin.categoryId = category._id;
        membershipCategory = category;
      } else {
        admin.categoryId = null;
      }
    }
    if (role) {
      // Keeping an existing director role is not a promotion: the staff screen
      // may still edit that account's name, so only a CHANGE to a role (or into
      // 'admin') runs the creatable check.
      if (role !== admin.role && !CREATABLE_STAFF_ROLES.includes(role)) {
        return res.status(400).json({
          error: role === 'admin'
            ? 'Directors are created by the platform owner, not from the staff screen.'
            : 'Invalid role.'
        });
      }
      admin.role = role;
      // Academics and the registrar are not class teachers. Leaving a stale
      // homeroom behind would let them show up in another teacher's class list.
      if (role !== 'homeroom_teacher' && !assignments?.some(a => a.assignmentType === 'homeroom')) {
        admin.homeroomGrade = null;
        admin.homeroomSection = null;
      }
    }
    await admin.save();

    if (assignments) {
      const homeroomAssign = assignments.find(a => a.assignmentType === 'homeroom');
      if (homeroomAssign) {
        admin.homeroomGrade = homeroomAssign.gradeLevel || null;
        admin.homeroomSection = homeroomAssign.section || null;
        await admin.save();
      } else if (role === 'homeroom_teacher' && !homeroomGrade && !homeroomSection) {
        admin.homeroomGrade = null;
        admin.homeroomSection = null;
        await admin.save();
      }
      await TeacherAssignment.deleteMany({ adminId: admin._id, schoolId: req.session.school_id });
      for (const a of assignments) {
        if (a.assignmentType === 'subject' && a.subjectId) {
          await TeacherAssignment.create({ adminId: admin._id, schoolId: req.session.school_id, assignmentType: 'subject', subjectId: a.subjectId });
        } else if (a.assignmentType === 'homeroom') {
          await TeacherAssignment.create({ adminId: admin._id, schoolId: req.session.school_id, assignmentType: 'homeroom', gradeLevel: a.gradeLevel, section: a.section });
        }
      }
    }

    // Record only what changed: an audit row full of unchanged values tells a
    // reviewer nothing. Passwords are never written to the trail.
    const after = {
      fullName: admin.fullName, role: admin.role, department: admin.department || '',
      categoryId: admin.categoryId ? String(admin.categoryId) : '',
      higherExamCreator: !!admin.higherExamCreator
    };

    // Membership can also be changed from the staff edit form. Record the same
    // category-scoped event the dedicated assignment route writes, so both
    // categories involved can show the move in their activity history.
    if (before.categoryId !== after.categoryId) {
      let previousCategoryName = '';
      if (before.categoryId) {
        const previous = await StaffCategory.findOne({
          _id: before.categoryId,
          schoolId: req.session.school_id
        }).select('name').lean();
        previousCategoryName = previous ? previous.name : '';
      }
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'staff_category_assign', targetType: 'admin', targetId: String(admin._id),
        details: {
          fullName: admin.fullName,
          role: admin.role,
          categoryId: after.categoryId,
          categoryName: after.categoryId ? (membershipCategory?.name || '') : '',
          previousCategoryId: before.categoryId,
          previousCategoryName
        }
      });
    }

    const changes = {};
    for (const k of Object.keys(after)) {
      if (String(before[k] ?? '') !== String(after[k] ?? '')) changes[k] = { from: before[k], to: after[k] };
    }
    if (assignments) changes.assignments = { count: assignments.length };
    if (Object.keys(changes).length) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'teacher_update', targetType: 'admin', targetId: String(admin._id), details: changes
      });
    }
    res.json({ teacher: safeStaffAccount(admin) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/teachers/:id', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const admin = await Admin.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!admin) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session) && !TEACHER_ONLY_STAFF_ROLES.includes(admin.role)) {
      return res.status(403).json({ error: 'The academic coordinator can only remove teacher accounts.' });
    }
    if (String(admin._id) === String(req.session.admin_id)) {
      return res.status(400).json({ error: 'Cannot delete your own account.' });
    }

    // A hard delete would leave exams, authored questions, classes and audit
    // history pointing at an account that no longer exists. Deactivation is the
    // supported way to retire a worker; deletion is only allowed for an account
    // that has never been referenced by school records.
    const [exams, questionBank, practiceQuizzes, examSchedules, classes, departments, homeroomHistory, schoolDirector] = await Promise.all([
      Exam.countDocuments({ schoolId: req.session.school_id, createdBy: admin._id }),
      QuestionBank.countDocuments({ schoolId: req.session.school_id, createdBy: admin._id }),
      PracticeQuizAssignment.countDocuments({ schoolId: req.session.school_id, createdBy: admin._id }),
      ExamSchedule.countDocuments({ schoolId: req.session.school_id, createdBy: admin._id }),
      Class.countDocuments({ schoolId: req.session.school_id, homeroomTeacherId: admin._id }),
      Department.countDocuments({ schoolId: req.session.school_id, headId: admin._id }),
      HomeroomAssignment.countDocuments({ schoolId: req.session.school_id, adminId: admin._id }),
      School.countDocuments({ _id: req.session.school_id, directorAdminId: admin._id })
    ]);
    const references = exams + questionBank + practiceQuizzes + examSchedules + classes + departments + homeroomHistory + schoolDirector;
    if (references > 0) {
      return res.status(409).json({
        error: 'This worker has historical records (exams, classes or assignments). Deactivate the account instead so the records keep resolving.',
        code: 'worker_has_history',
        references: { exams, questionBank, practiceQuizzes, examSchedules, classes, departments, homeroomHistory, schoolDirector }
      });
    }

    await TeacherAssignment.deleteMany({ adminId: admin._id, schoolId: req.session.school_id });
    await Admin.deleteOne({ _id: admin._id });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'teacher_delete', targetType: 'admin', targetId: String(admin._id),
      details: { fullName: admin.fullName, role: admin.role, department: admin.department || '' }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Worker employment status & bulk operations ----------
// Employment status (Admin.isActive) is deliberately separate from live
// presence (isOnline/lastSeen): switching an account off says the school no
// longer employs or admits that person, while being offline only says they are
// not connected right now. Neither operation deletes historical records.

function mayManageWorkerAccount(session, worker) {
  if (isDirector(session)) return true;
  return TEACHER_ONLY_STAFF_ROLES.includes(worker.role);
}

router.patch('/teachers/:id/status', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const { isActive, reason } = req.body;
    if (typeof isActive !== 'boolean') {
      return res.status(400).json({ error: 'Employment status must be active or inactive.' });
    }
    const admin = await Admin.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!admin) return res.status(404).json({ error: 'Not found' });
    if (!mayManageWorkerAccount(req.session, admin)) {
      return res.status(403).json({ error: 'The academic coordinator can only manage teacher accounts.' });
    }
    if (!isActive && String(admin._id) === String(req.session.admin_id)) {
      return res.status(400).json({ error: 'You cannot deactivate your own account.' });
    }

    const before = admin.isActive !== false;
    admin.isActive = isActive;
    admin.inactiveReason = isActive ? '' : String(reason || '').trim().slice(0, 200);
    if (!isActive) admin.isOnline = false;
    await admin.save();

    if (before !== isActive) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'teacher_status_change', targetType: 'admin', targetId: String(admin._id),
        details: {
          fullName: admin.fullName, role: admin.role,
          from: before ? 'active' : 'inactive',
          to: isActive ? 'active' : 'inactive',
          reason: admin.inactiveReason || ''
        }
      });
    }
    res.json({ teacher: safeStaffAccount(admin) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Bulk operations are limited to two reversible workforce changes: moving
// people into a department and switching employment status. There is no bulk
// delete and no role/permission escalation here. Each record is validated and
// authorised individually, so a mixed selection reports exactly which workers
// were updated and which were refused.
router.patch('/teachers/bulk', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const requested = Array.isArray(req.body.ids) ? req.body.ids : [];
    const ids = [...new Set(requested.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!ids.length) return res.status(400).json({ error: 'Select at least one worker.' });
    if (ids.length > 100) return res.status(400).json({ error: 'Select at most 100 workers at a time.' });

    const action = String(req.body.action || '');
    if (action !== 'department' && action !== 'status') {
      return res.status(400).json({ error: 'Unsupported bulk action.' });
    }

    let department = '';
    let isActive = false;
    let reason = '';
    if (action === 'department') {
      department = String(req.body.department || '').trim().slice(0, 80);
      if (!department) return res.status(400).json({ error: 'Enter a department name.' });
    } else {
      if (typeof req.body.isActive !== 'boolean') {
        return res.status(400).json({ error: 'Choose active or inactive.' });
      }
      isActive = req.body.isActive;
      reason = String(req.body.reason || '').trim().slice(0, 200);
    }

    const invalidIds = ids.filter((id) => !mongoose.Types.ObjectId.isValid(id));
    const validIds = ids.filter((id) => mongoose.Types.ObjectId.isValid(id));
    const found = validIds.length
      ? await Admin.find({ _id: { $in: validIds }, schoolId: req.session.school_id })
      : [];
    const byId = new Map(found.map((doc) => [String(doc._id), doc]));
    const updated = [];
    const failed = invalidIds.map((id) => ({ id, name: '', error: 'Not a valid worker id.' }));

    for (const id of validIds) {
      const admin = byId.get(id);
      if (!admin) {
        failed.push({ id, name: '', error: 'Worker not found in this school.' });
        continue;
      }
      if (!mayManageWorkerAccount(req.session, admin)) {
        failed.push({ id, name: admin.fullName, error: 'The academic coordinator can only manage teacher accounts.' });
        continue;
      }
      if (action === 'status' && !isActive && String(admin._id) === String(req.session.admin_id)) {
        failed.push({ id, name: admin.fullName, error: 'You cannot deactivate your own account.' });
        continue;
      }

      if (action === 'department') {
        admin.department = department;
      } else {
        const before = admin.isActive !== false;
        admin.isActive = isActive;
        admin.inactiveReason = isActive ? '' : reason;
        if (!isActive) admin.isOnline = false;
        if (before !== isActive) {
          await logAudit({
            schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
            action: 'teacher_status_change', targetType: 'admin', targetId: String(admin._id),
            details: {
              fullName: admin.fullName, role: admin.role,
              from: before ? 'active' : 'inactive',
              to: isActive ? 'active' : 'inactive',
              reason: admin.inactiveReason || '', bulk: true
            }
          });
        }
      }
      await admin.save();
      if (action === 'department') {
        await logAudit({
          schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
          action: 'teacher_department_change', targetType: 'admin', targetId: String(admin._id),
          details: { fullName: admin.fullName, role: admin.role, department, bulk: true }
        });
      }
      updated.push({
        _id: String(admin._id), fullName: admin.fullName, role: admin.role,
        department: admin.department || '', isActive: admin.isActive !== false
      });
    }

    res.json({ action, updated, failed });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Staff categories (director defines, academics assigns) ----------
// Director-only to create/edit/delete the labels (and the extra access they
// grant); the academic coordinator (and the director) can assign teachers to
// them. Everything is audit-logged.
//
// A category NEVER changes a role. Its capabilities are additive grants that
// the existing requirePermission guard reads live from the member's category.
// Role-only guards (staff management, academic structure, admissions) still run
// first, so a category cannot walk around a separation of duties.

const CATEGORY_ICON_KEYS = new Set(CATEGORY_ICONS.map((icon) => icon.key));
const CATEGORY_COLOR_KEYS = new Set(CATEGORY_COLORS.map((color) => color.key));

function categoryJson(category, memberCount = 0) {
  const plain = category && typeof category.toObject === 'function'
    ? category.toObject()
    : { ...category };
  return { ...plain, memberCount };
}

function normalizeCategoryName(value) {
  return String(value || '').trim().replace(/\s+/g, ' ');
}

// Only strings that exist in the permission matrix may be stored: a typo must
// be rejected at the door rather than sitting in a category granting nothing.
// Restricted capabilities are rejected when newly added, but an existing grant
// may be sent back unchanged so editing a name or description does not silently
// delete access (the UI surfaces it as needing review and lets the director
// remove it deliberately).
function parseCategoryPermissions(list, existing = []) {
  if (!Array.isArray(list)) {
    return { error: 'Additional access must be a list of capability identifiers.' };
  }
  const valid = new Set(Object.values(PERMISSIONS));
  const existingSet = new Set((Array.isArray(existing) ? existing : []).map(String));
  const unique = [];
  for (const raw of list) {
    if (typeof raw !== 'string') {
      return { error: 'Each capability must be a permission identifier.' };
    }
    const key = raw.trim();
    if (!key) continue;
    if (!valid.has(key)) {
      return {
        error: `Unknown capability: ${key}.`,
        code: 'unknown_permission',
        permission: key
      };
    }
    if (isRestrictedPermission(key) && !existingSet.has(key)) {
      const capability = capabilityFor(key);
      return {
        error: `${capability ? capability.label : key} cannot be granted through a staff category.`,
        code: 'restricted_permission',
        permission: key,
        reason: capability ? capability.restrictedReason : ''
      };
    }
    if (!unique.includes(key)) unique.push(key);
  }
  if (unique.length > 60) {
    return { error: 'A category can hold at most 60 additional capabilities.' };
  }
  return { permissions: unique };
}

// Restricted grants may remain on an existing category so a name/description
// edit does not silently remove a member's current access. They must not be
// handed to anyone new through that category; the director must remove the
// restricted grant deliberately before the category can be assigned again.
function restrictedGrantsForNewMember(category, currentCategoryId = null) {
  if (!category) return [];
  if (String(currentCategoryId || '') === String(category._id || '')) return [];
  return (category.permissions || []).filter(isRestrictedPermission);
}

function parseCategoryIcon(value, existing = '') {
  const key = String(value || '').trim();
  if (!key) return { icon: '' };
  if (CATEGORY_ICON_KEYS.has(key)) return { icon: key };
  // Preserve a legacy custom value untouched; it is only ever rendered through
  // the icon catalogue in the client.
  if (existing && key === existing && key.length <= 40) return { icon: key };
  return { error: 'Choose one of the available category icons.' };
}

function parseCategoryColor(value, existing = '') {
  const key = String(value || '').trim();
  if (!key) return { color: '' };
  if (CATEGORY_COLOR_KEYS.has(key)) return { color: key };
  // Existing categories may predate the palette. Keep their value unchanged;
  // anything new must be one of the accessible palette keys.
  if (existing && key === existing && key.length <= 40) return { color: key };
  return { error: 'Choose one of the available category colours.' };
}

async function memberCountFor(schoolId, categoryId) {
  return Admin.countDocuments({ schoolId, categoryId });
}

// The permission catalogue for the category editor and the read-only guide.
// Grouped by module and enriched with friendly labels, descriptions, presets,
// visual identity options and restricted-capability explanations.
router.get('/staff-categories/permission-catalog', requireAdmin, staffManagementOnly, (req, res) => {
  res.json(catalogueForClient());
});

router.get('/staff-categories', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const schoolId = new mongoose.Types.ObjectId(req.session.school_id);
    const [categories, counts] = await Promise.all([
      StaffCategory.find({ schoolId }).sort({ name: 1 }),
      Admin.aggregate([
        { $match: { schoolId, categoryId: { $ne: null } } },
        { $group: { _id: '$categoryId', count: { $sum: 1 } } }
      ])
    ]);
    const countMap = new Map(counts.map((row) => [String(row._id), row.count]));
    res.json({
      categories: categories.map((category) => categoryJson(category, countMap.get(String(category._id)) || 0))
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// A category detail view: overview, member identities, and the real audit
// events that name this category or one of its membership changes. No staff
// credentials or unrelated personal data are returned.
router.get('/staff-categories/:id', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const { id } = req.params;
    if (!mongoose.Types.ObjectId.isValid(id)) return res.status(404).json({ error: 'Not found' });
    const schoolId = req.session.school_id;
    const category = await StaffCategory.findOne({ _id: id, schoolId });
    if (!category) return res.status(404).json({ error: 'Not found' });

    const [members, rawActivity] = await Promise.all([
      Admin.find({ schoolId, categoryId: category._id })
        .select('fullName username role department isActive isOnline lastSeen profileImage categoryId createdAt')
        .sort({ fullName: 1 })
        .lean(),
      AuditLog.find({
        schoolId,
        $or: [
          { targetType: 'staff_category', targetId: String(category._id) },
          { action: 'staff_category_assign', 'details.categoryId': String(category._id) },
          { action: 'staff_category_assign', 'details.previousCategoryId': String(category._id) }
        ]
      }).sort({ createdAt: -1 }).limit(50).lean()
    ]);

    const actorIds = [...new Set(rawActivity
      .map((entry) => String(entry.actorId || ''))
      .filter((actorId) => /^[a-f0-9]{24}$/i.test(actorId)))];
    const actors = actorIds.length
      ? await Admin.find({ _id: { $in: actorIds }, schoolId }).select('fullName role').lean()
      : [];
    const actorMap = new Map(actors.map((actor) => [String(actor._id), actor]));
    const activity = rawActivity.map((entry) => {
      const actor = actorMap.get(String(entry.actorId || ''));
      return {
        ...entry,
        actorName: actor ? actor.fullName : '',
        actorRole: actor ? actor.role : ''
      };
    });

    res.json({
      category: categoryJson(category, members.length),
      members,
      activity
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/staff-categories', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const name = normalizeCategoryName(req.body.name);
    const description = String(req.body.description || '').trim();
    if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Category name must be 2-60 characters.' });
    if (description.length > 300) return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
    const color = parseCategoryColor(req.body.color, '');
    if (color.error) return res.status(400).json({ error: color.error });
    const icon = parseCategoryIcon(req.body.icon, '');
    if (icon.error) return res.status(400).json({ error: icon.error });
    const permissions = parseCategoryPermissions(req.body.permissions || [], []);
    if (permissions.error) {
      return res.status(400).json({
        error: permissions.error,
        code: permissions.code,
        permission: permissions.permission,
        reason: permissions.reason
      });
    }

    const dup = await StaffCategory.findOne({
      schoolId: req.session.school_id,
      name: new RegExp(`^${escapeRegex(name)}$`, 'i')
    });
    if (dup) return res.status(400).json({ error: 'A category with that name already exists.' });

    const category = await StaffCategory.create({
      schoolId: req.session.school_id,
      name,
      description,
      color: color.color,
      icon: icon.icon,
      permissions: permissions.permissions,
      createdBy: String(req.session.admin_id)
    });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'staff_category_create', targetType: 'staff_category', targetId: String(category._id),
      details: {
        name: category.name,
        permissions: category.permissions,
        permissionCount: category.permissions.length
      }
    });
    res.json({ category: categoryJson(category, 0) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/staff-categories/:id', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const category = await StaffCategory.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!category) return res.status(404).json({ error: 'Not found' });

    const before = {
      name: category.name,
      description: category.description || '',
      color: category.color || '',
      icon: category.icon || '',
      permissions: [...(category.permissions || [])]
    };
    const solved = {};

    if (req.body.name !== undefined) {
      const name = normalizeCategoryName(req.body.name);
      if (name.length < 2 || name.length > 60) return res.status(400).json({ error: 'Category name must be 2-60 characters.' });
      const dup = await StaffCategory.findOne({
        schoolId: req.session.school_id,
        name: new RegExp(`^${escapeRegex(name)}$`, 'i'),
        _id: { $ne: category._id }
      });
      if (dup) return res.status(400).json({ error: 'A category with that name already exists.' });
      solved.name = name;
    }
    if (req.body.description !== undefined) {
      const description = String(req.body.description || '').trim();
      if (description.length > 300) return res.status(400).json({ error: 'Description must be 300 characters or fewer.' });
      solved.description = description;
    }
    if (req.body.color !== undefined) {
      const color = parseCategoryColor(req.body.color, before.color);
      if (color.error) return res.status(400).json({ error: color.error });
      solved.color = color.color;
    }
    if (req.body.icon !== undefined) {
      const icon = parseCategoryIcon(req.body.icon, before.icon);
      if (icon.error) return res.status(400).json({ error: icon.error });
      solved.icon = icon.icon;
    }
    if (req.body.permissions !== undefined) {
      const permissions = parseCategoryPermissions(req.body.permissions, before.permissions);
      if (permissions.error) {
        return res.status(400).json({
          error: permissions.error,
          code: permissions.code,
          permission: permissions.permission,
          reason: permissions.reason
        });
      }
      solved.permissions = permissions.permissions;
    }

    const addedPermissions = (solved.permissions || before.permissions)
      .filter((permission) => !before.permissions.includes(permission));
    const removedPermissions = before.permissions
      .filter((permission) => !(solved.permissions || before.permissions).includes(permission));

    // A director who is a member of a category must not be able to add access to
    // their own account through an edit. Remove the account from the category
    // first, or have another director make the change.
    if (addedPermissions.length) {
      const selfIsMember = await Admin.exists({
        _id: req.session.admin_id,
        schoolId: req.session.school_id,
        categoryId: category._id
      });
      if (selfIsMember) {
        return res.status(403).json({
          error: 'You cannot add capabilities to a category that includes your own account. Remove yourself from the category first.'
        });
      }
    }

    if (solved.name !== undefined) category.name = solved.name;
    if (solved.description !== undefined) category.description = solved.description;
    if (solved.color !== undefined) category.color = solved.color;
    if (solved.icon !== undefined) category.icon = solved.icon;
    if (solved.permissions !== undefined) category.permissions = solved.permissions;
    category.updatedAt = new Date();
    await category.save();

    const changes = {};
    if (category.name !== before.name) changes.name = { from: before.name, to: category.name };
    if ((category.description || '') !== before.description) changes.description = { changed: true };
    if ((category.color || '') !== before.color) changes.color = { from: before.color, to: category.color || '' };
    if ((category.icon || '') !== before.icon) changes.icon = { from: before.icon, to: category.icon || '' };
    if (addedPermissions.length || removedPermissions.length) {
      changes.capabilities = {
        added: addedPermissions,
        removed: removedPermissions
      };
    }

    if (Object.keys(changes).length) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'staff_category_update', targetType: 'staff_category', targetId: String(category._id),
        details: {
          name: category.name,
          changes,
          permissions: category.permissions,
          addedPermissions,
          removedPermissions
        }
      });
    }
    res.json({ category: categoryJson(category, await memberCountFor(req.session.school_id, category._id)) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/staff-categories/:id', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const category = await StaffCategory.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!category) return res.status(404).json({ error: 'Not found' });
    // Detach the people first, so a deleted category cannot linger as a stale id
    // on staff records. This removes only the membership and the extra grants
    // derived from it; roles and unrelated assignments are untouched.
    const unassigned = await Admin.countDocuments({
      schoolId: req.session.school_id,
      categoryId: category._id
    });
    await Admin.updateMany(
      { schoolId: req.session.school_id, categoryId: category._id },
      { $set: { categoryId: null } }
    );
    await StaffCategory.deleteOne({ _id: category._id });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'staff_category_delete', targetType: 'staff_category', targetId: String(category._id),
      details: {
        name: category.name,
        memberCount: unassigned,
        permissions: category.permissions || []
      }
    });
    res.json({ ok: true, unassigned, name: category.name });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Assign (or clear, with a null/empty categoryId) one staff member's category.
// The model supports one category per worker; adding someone to a second
// category moves them and removes the grants derived from the first.
router.put('/staff/:id/category', requireAdmin, staffManagementOnly, async (req, res) => {
  try {
    const admin = await Admin.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!admin) return res.status(404).json({ error: 'Not found' });
    // The academic coordinator only categorises teachers, mirroring the rest of
    // their staff-management powers.
    if (!isDirector(req.session) && !TEACHER_ONLY_STAFF_ROLES.includes(admin.role)) {
      return res.status(403).json({ error: 'The academic coordinator can only categorise teacher accounts.' });
    }

    const categoryId = req.body.categoryId ? String(req.body.categoryId) : null;
    let category = null;
    if (categoryId) {
      if (!mongoose.Types.ObjectId.isValid(categoryId)) {
        return res.status(400).json({ error: 'Category not found.' });
      }
      category = await StaffCategory.findOne({ _id: categoryId, schoolId: req.session.school_id });
      if (!category) return res.status(400).json({ error: 'Category not found.' });
      const restricted = restrictedGrantsForNewMember(category, admin.categoryId);
      if (restricted.length) {
        return res.status(400).json({
          error: 'This category contains restricted legacy access and cannot be assigned to new members. Remove the restricted grants first.',
          code: 'restricted_category_assignment',
          permissions: restricted
        });
      }
    }

    // Self-service privileged access is never allowed through membership. A
    // category without extra grants is just an organisational label, so that
    // case remains available.
    if (category && String(admin._id) === String(req.session.admin_id) && (category.permissions || []).length) {
      return res.status(400).json({
        error: 'You cannot add your own account to a category that grants additional access.'
      });
    }

    const previousCategoryId = admin.categoryId ? String(admin.categoryId) : '';
    let previousCategoryName = '';
    if (previousCategoryId && previousCategoryId !== String(category?._id || '')) {
      const previous = await StaffCategory.findOne({
        _id: previousCategoryId,
        schoolId: req.session.school_id
      }).select('name').lean();
      previousCategoryName = previous ? previous.name : '';
    }

    admin.categoryId = category ? category._id : null;
    await admin.save();

    if (previousCategoryId !== String(category?._id || '')) {
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'staff_category_assign', targetType: 'admin', targetId: String(admin._id),
        details: {
          fullName: admin.fullName,
          role: admin.role,
          categoryId: category ? String(category._id) : '',
          categoryName: category ? category.name : '',
          previousCategoryId,
          previousCategoryName
        }
      });
    }

    res.json({
      teacher: {
        _id: String(admin._id),
        fullName: admin.fullName,
        username: admin.username,
        role: admin.role,
        department: admin.department || '',
        categoryId: admin.categoryId ? String(admin.categoryId) : null,
        isActive: admin.isActive !== false
      },
      category: category ? categoryJson(category, await memberCountFor(req.session.school_id, category._id)) : null
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exams ----------
router.get('/exams', requireAdmin, academicDataOnly, async (req, res) => {
  const filter = { schoolId: req.session.school_id };
  if (isSubjectTeacher(req.session) || isHomeroomTeacher(req.session)) {
    // teachers see only exams they created plus subject-assigned
    const assign = await TeacherAssignment.find({ adminId: req.session.admin_id, assignmentType: 'subject', schoolId: req.session.school_id }).select('subjectId');
    const subjectIds = assign.map(a => a.subjectId);
    filter.$or = [{ createdBy: new mongoose.Types.ObjectId(req.session.admin_id) }, { subjectId: { $in: subjectIds } }];
  }
  const exams = await Exam.find(filter).sort({ createdAt: -1 });
  // Apply due schedule transitions before listing, so the admin list cannot show
  // an exam as pending after its scheduled start, or active after its end.
  await applyScheduleBulk(exams);
  res.json({ exams });
});

// Reading an exam's paper is broader than editing it: the creator, the director
// and the academic coordinator can all inspect any exam in the school, and a
// teacher can inspect a paper for a subject assigned to them. Writes belong to
// the creator and to teachers assigned to that subject (canManageExam).
async function canViewExam(session, exam) {
  if (!session || !exam) return false;
  if (isDirector(session) || isAcademic(session) || session.higherExamCreator === true) return true;
  if (String(exam.createdBy) === String(session.admin_id)) return true;
  if (!isSubjectTeacher(session) && !isHomeroomTeacher(session)) return false;
  if (!exam.subjectId) return false;
  const assigned = await TeacherAssignment.exists({
    schoolId: session.school_id,
    adminId: session.admin_id,
    assignmentType: 'subject',
    subjectId: exam.subjectId
  });
  return !!assigned;
}

// ---------- Exam calculator ----------
// Shared rules for both create and update: the creator turns the calculator on or
// off, and supplies the password students must type to open it.
//
// The password is never returned by any endpoint and is never stored in the
// clear. Changing it requires sending a new value; omitting it keeps whatever is
// already set, so editing an exam's title cannot silently lock every student
// out of the calculator.
const CALCULATOR_MIN_PASSWORD = 4;

async function applyCalculatorSettings(exam, req, { creating }) {
  const wantsCalculator = req.body.calculatorEnabled === true;
  const password = typeof req.body.calculatorPassword === 'string' ? req.body.calculatorPassword : '';

  if (!wantsCalculator) {
    exam.calculatorEnabled = false;
    // Drop the hash with the feature. A disabled calculator holding a live
    // shared secret is only a secret waiting to be switched back on by accident.
    exam.calculatorPasswordHash = '';
    return;
  }

  if (password) {
    if (password.length < CALCULATOR_MIN_PASSWORD) {
      const err = new Error(`Calculator password must be at least ${CALCULATOR_MIN_PASSWORD} characters.`);
      err.status = 400;
      throw err;
    }
    exam.calculatorPasswordHash = await bcrypt.hash(password, 10);
  } else if (creating || !exam.calculatorPasswordHash) {
    const err = new Error('Set a calculator password, or no student will be able to open the calculator.');
    err.status = 400;
    throw err;
  }

  exam.calculatorEnabled = true;
}

// ---------- Exam entry password ----------
// Every exam the admin UI creates carries its own start password, announced to
// the class at the exam center. It is stored as a bcrypt hash and never exposed
// by any exam or session endpoint. On create the password is mandatory when the
// paper is being opened (set live or scheduled) so a paper cannot go out to
// students with no gate at all; updating an exam only ever *replaces* a
// password that was explicitly sent, so a title edit cannot lock everybody out.
const EXAM_MIN_PASSWORD = 4;

async function applyExamPassword(exam, req, body) {
  const password = typeof body.examPassword === 'string' ? body.examPassword : '';
  if (!password) return;
  if (password.length < EXAM_MIN_PASSWORD) {
    const err = new Error(`Exam password must be at least ${EXAM_MIN_PASSWORD} characters.`);
    err.status = 400;
    throw err;
  }
  exam.examPasswordHash = await bcrypt.hash(password, 10);
}

// ---------- Exam reference material ----------
// A paper may hand students a reading passage, a constants/formula sheet, or
// both. The server validates and derives the type from what was actually
// supplied, so the student payload can never claim a passage that is empty.
// Updates are partial: an omitted field keeps its stored value, while an empty
// string explicitly clears it.
const REFERENCE_MAX_CHARS = 20000;
const REFERENCE_TYPES = new Set(['passage', 'constants', 'reference']);

function applyReferenceMaterial(exam, body, { creating }) {
  const owner = body && typeof body === 'object' ? body : {};
  const has = (key) => Object.prototype.hasOwnProperty.call(owner, key);
  const touched = ['referenceType', 'referenceTitle', 'referenceContent', 'referenceConstants'].some(has);
  if (!touched && !creating) return;

  const read = (key) => (has(key)
    ? String(owner[key] == null ? '' : owner[key])
    : String(exam[key] || ''));
  const title = read('referenceTitle').trim();
  const content = read('referenceContent');
  const constants = read('referenceConstants');

  if (content.length > REFERENCE_MAX_CHARS || constants.length > REFERENCE_MAX_CHARS) {
    const err = new Error(`Reference material is limited to ${REFERENCE_MAX_CHARS} characters per block.`);
    err.status = 400;
    throw err;
  }

  let type = read('referenceType').trim();
  if (type && !REFERENCE_TYPES.has(type)) {
    const err = new Error('Choose a valid reference material type.');
    err.status = 400;
    throw err;
  }
  const hasContent = content.trim().length > 0;
  const hasConstants = constants.trim().length > 0;
  // An explicit type is authoritative even when the text lives in the other
  // block (a constants sheet may be edited in the passage box). Only derive a
  // type when the form did not send one, and clear it when nothing is supplied.
  if (!hasContent && !hasConstants) {
    type = '';
  } else if (!type) {
    type = hasContent && hasConstants ? 'reference' : hasConstants ? 'constants' : 'passage';
  }

  exam.referenceType = type;
  exam.referenceTitle = title;
  exam.referenceContent = content;
  exam.referenceConstants = constants;
}

router.post('/exams', requireAdmin, examAuthorOnly, async (req, res) => {
  const { title, gradeLevel, durationMinutes, subjectId, maxMarks, semester, weight } = req.body;
  try {
    if (!title || !gradeLevel) return res.status(400).json({ error: 'Title and grade required.' });
    // Assessment weight (contribution to the final subject mark) is optional and
    // distinct from maxMarks (the raw maximum). When supplied it must be sane.
    let parsedWeight = null;
    if (weight !== undefined && weight !== null && weight !== '') {
      parsedWeight = Number(weight);
      if (!Number.isFinite(parsedWeight) || parsedWeight < 0 || parsedWeight > 100) {
        return res.status(400).json({ error: 'The assessment weight must be a number between 0 and 100.' });
      }
    }
    // Subject teachers (including homeroom teachers who are also assigned
    // subjects) may only create/generate exams for subjects they are assigned.
    if (!isDirector(req.session) && subjectId) {
      const assign = await TeacherAssignment.findOne({
        schoolId: req.session.school_id,
        adminId: req.session.admin_id,
        assignmentType: 'subject',
        subjectId
      });
      if (!assign) {
        return res.status(403).json({ error: 'You can only create exams for subjects assigned to you.' });
      }
    }
    const currentExamYear = await getCurrentAcademicYear(req.session.school_id);
    const lockdown = lockdownSettingsFromInput(req.body);
    const exam = new Exam({
      schoolId: req.session.school_id,
      title,
      gradeLevel,
      durationMinutes: durationMinutes || 30,
      createdBy: req.session.admin_id,
      subjectId: subjectId || null,
      maxMarks: maxMarks || 10,
      weight: parsedWeight,
      semester: semester || 1,
      includeInFinalMark: req.body.includeInFinalMark === false ? false : true,
      proctorEnabled: req.body.proctorEnabled === false ? false : true,
      requireProctorExtension: req.body.requireProctorExtension === true,
      lockdownMode: lockdown.mode,
      lockdownRequireFullscreen: lockdown.requireFullscreen,
      lockdownGraceSeconds: lockdown.graceSeconds,
      lockdownAutoSubmitAfter: lockdown.autoSubmitAfter,
      academicYear: req.body.academicYear || (currentExamYear ? currentExamYear.name : '')
    });
    // A new exam can be scheduled straight away. Validate before saving so a
    // malformed date is a 400 rather than a paper that never opens.
    for (const field of ['scheduledStart', 'scheduledEnd']) {
      const value = req.body[field];
      if (value === undefined || value === null || value === '') continue;
      const d = new Date(value);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ error: 'The scheduled date/time is not valid.' });
      }
      exam[field] = d;
    }
    if (exam.scheduledStart && exam.scheduledEnd && exam.scheduledEnd <= exam.scheduledStart) {
      return res.status(400).json({ error: 'The exam must end after it starts.' });
    }
    // A paper may be created straight into a live state. The status is applied
    // here on create so a `status: 'active'` request actually opens the paper,
    // mirroring the PUT route's behaviour.
    if (req.body.status) {
      exam.status = req.body.status;
      if (req.body.status === 'active') exam.startedAt = exam.startedAt || new Date();
    }
    // A paper that is opening now (or is scheduled to later) must have a start
    // password, so the exam center always has one to pronounce. A draft kept in
    // `pending` may be saved before a password is chosen.
    const goingLive = exam.status === 'active'
      || (req.body.scheduledStart && String(req.body.scheduledStart) !== '' && String(req.body.scheduledStart) !== 'null');
    if (goingLive && !String(req.body.examPassword || '').trim()) {
      return res.status(400).json({ error: 'An exam password is required while the exam goes live. Students get it at the exam center.' });
    }
    await applyExamPassword(exam, req, req.body);
    await applyCalculatorSettings(exam, req, { creating: true });
    applyReferenceMaterial(exam, req.body, { creating: true });
    await exam.save();
    res.json({ exam });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});

router.put('/exams/:id', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
    }
    const { title, durationMinutes, status, maxMarks, subjectId, semester } = req.body;
    // Parse the schedule up front so a typo is reported as a 400 rather than
    // silently stored as an Invalid Date that never fires.
    const scheduleInput = {};
    for (const field of ['scheduledStart', 'scheduledEnd']) {
      if (req.body[field] === undefined) continue;
      if (req.body[field] === null || req.body[field] === '') { scheduleInput[field] = null; continue; }
      const d = new Date(req.body[field]);
      if (Number.isNaN(d.getTime())) {
        return res.status(400).json({ error: 'The scheduled date/time is not valid.' });
      }
      scheduleInput[field] = d;
    }
    if (scheduleInput.scheduledStart && scheduleInput.scheduledEnd
        && scheduleInput.scheduledEnd.getTime() <= scheduleInput.scheduledStart.getTime()) {
      return res.status(400).json({ error: 'The exam must end after it starts.' });
    }
    const before = {
      includeInFinalMark: exam.includeInFinalMark,
      maxMarks: exam.maxMarks,
      subjectId: String(exam.subjectId || ''),
      semester: exam.semester,
      academicYear: exam.academicYear,
      status: exam.status
    };
    if (title) exam.title = title;
    if (durationMinutes) exam.durationMinutes = durationMinutes;
    if (maxMarks) exam.maxMarks = maxMarks;
    // Assessment weight: a number 0-100, or cleared to null (fall back to
    // maxMarks). Absent from the body means "leave unchanged" (partial update).
    if (req.body.weight !== undefined) {
      if (req.body.weight === null || req.body.weight === '') {
        exam.weight = null;
      } else {
        const w = Number(req.body.weight);
        if (!Number.isFinite(w) || w < 0 || w > 100) {
          return res.status(400).json({ error: 'The assessment weight must be a number between 0 and 100.' });
        }
        exam.weight = w;
      }
    }
    if (subjectId !== undefined) exam.subjectId = subjectId || null;
    if (semester) exam.semester = semester;
    if (typeof req.body.includeInFinalMark === 'boolean') exam.includeInFinalMark = req.body.includeInFinalMark;
    // Partial-update rule as elsewhere: only touch proctoring when the caller
    // said something about it, so a form that predates the feature cannot switch
    // it off (or demand the extension) by omission.
    if (typeof req.body.proctorEnabled === 'boolean') exam.proctorEnabled = req.body.proctorEnabled;
    if (typeof req.body.requireProctorExtension === 'boolean') exam.requireProctorExtension = req.body.requireProctorExtension;
    // Lockdown is also a partial update: a form that predates it must not reset
    // an exam the invigilator already configured. The settings are clamped here
    // rather than trusted from the browser.
    const lockdownTouched =
      req.body.lockdownMode !== undefined ||
      req.body.lockdownRequireFullscreen !== undefined ||
      req.body.lockdownGraceSeconds !== undefined ||
      req.body.lockdownAutoSubmitAfter !== undefined;
    if (lockdownTouched) {
      const lockdown = lockdownSettingsFromInput(req.body);
      exam.lockdownMode = lockdown.mode;
      exam.lockdownRequireFullscreen = lockdown.requireFullscreen;
      exam.lockdownGraceSeconds = lockdown.graceSeconds;
      exam.lockdownAutoSubmitAfter = lockdown.autoSubmitAfter;
    }
    // Only touch the calculator when the caller actually said something about it.
    // This PUT is a partial update, so a body without calculatorEnabled (a form
    // that knows nothing about calculators) must not switch the feature off and
    // strand every student mid-exam.
    if (typeof req.body.calculatorEnabled === 'boolean') {
      await applyCalculatorSettings(exam, req, { creating: false });
    }
    // Same partial-update rule for the entry password: it changes only when the
    // caller sent a fresh one. Sending examPassword:'' keeps whatever is stored
    // rather than erasing the gate, so a stale form cannot unlock a paper.
    if (String(req.body.examPassword || '') !== '') {
      await applyExamPassword(exam, req, req.body);
    }
    applyReferenceMaterial(exam, req.body, { creating: false });
    // An explicit `status` beats the schedule for the current state: if a
    // creator clicks "Set Active" now, the paper opens now. The stored schedule
    // is still saved, because it is a separate setting the teacher may want to
    // keep for later.
    for (const [field, value] of Object.entries(scheduleInput)) {
      exam[field] = value;
    }
    if (status) {
      exam.status = status;
      if (status === 'active' && !exam.startedAt) exam.startedAt = new Date();
      if (status === 'closed') exam.endedAt = exam.endedAt || new Date();
    } else {
      // Re-evaluate immediately so setting a start time in the past opens the
      // exam now, instead of waiting for the next read.
      await applySchedule(exam);
    }
    await exam.save();

    // A manual close files the paper into the shared question bank, exactly
    // like a scheduled close. Keyed on the id, so reopening and closing again
    // files nothing twice.
    if (exam.status === 'closed' && before.status !== 'closed') {
      await archiveExamToBankSafe(exam._id);
    }

    // Changing whether the exam counts, or how it is weighted, changes every
    // auto-calculated mark it feeds. Recompute so the toggle applies to marks
    // already recorded, not just future submissions.
    const moved = before.includeInFinalMark !== exam.includeInFinalMark
      || String(before.maxMarks) !== String(exam.maxMarks)
      || before.subjectId !== String(exam.subjectId || '')
      || String(before.semester) !== String(exam.semester);
    if (moved) {
      examContributionsChanged(exam);
      // A moved exam leaves marks behind under its old subject/semester too.
      if (before.subjectId && before.subjectId !== String(exam.subjectId || '')) {
        examContributionsChanged({
          schoolId: exam.schoolId,
          subjectId: before.subjectId,
          gradeLevel: exam.gradeLevel,
          semester: before.semester,
          academicYear: before.academicYear
        });
      }
    }
    res.json({ exam });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});

router.delete('/exams/:id', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
    }
    await ExamQuestion.deleteMany({ examId: exam._id });
    await Exam.deleteOne({ _id: exam._id });
    // The exam was a contributor to auto-calculated marks. Recompute so those
    // scores fall back correctly instead of keeping the deleted contribution.
    if (exam.subjectId) examContributionsChanged(exam);
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam Questions ----------
router.get('/exams/:id/questions', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canViewExam(req.session, exam))) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const questions = await ExamQuestion.find({ examId: exam._id });
    res.json({ exam, questions });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/exams/:id/questions', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
    }
    const { questionText, questionType, options, correctAnswer, points } = req.body;
    const q = await ExamQuestion.create({
      examId: exam._id,
      questionText,
      questionType: questionType || 'mcq',
      options: options || [],
      correctAnswer: correctAnswer || '',
      points: points || 1
    });
    res.json({ question: q });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/questions/:qid', requireAdmin, examAuthorOnly, async (req, res) => {
  // Scoped to the caller's school through the owning exam. An unscoped
  // findByIdAndUpdate here would let any teacher edit another school's paper.
  const q = await ExamQuestion.findById(req.params.qid);
  if (!q) return res.status(404).json({ error: 'Not found' });
  const exam = await Exam.findOne({ _id: q.examId, schoolId: req.session.school_id });
  if (!exam) return res.status(404).json({ error: 'Not found' });
  // Same authorship rule as the GET/POST siblings: the paper's creator or a
  // teacher assigned to its subject may change its questions. Directors and
  // academics review read-only.
  if (!(await canManageExam(req.session, exam))) {
    return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
  }
  // Copy rather than spread req.body: an id or examId in the payload must not be
  // able to move the question to a different exam or overwrite its own id.
  const { questionText, questionType, options, correctAnswer, points } = req.body;
  if (questionText !== undefined) q.questionText = questionText;
  if (questionType !== undefined) q.questionType = questionType;
  if (options !== undefined) q.options = options;
  if (correctAnswer !== undefined) q.correctAnswer = correctAnswer;
  if (points !== undefined) q.points = points;
  await q.save();
  res.json({ question: q });
});

router.delete('/questions/:qid', requireAdmin, examAuthorOnly, async (req, res) => {
  const q = await ExamQuestion.findById(req.params.qid);
  if (!q) return res.status(404).json({ error: 'Not found' });
  const exam = await Exam.findOne({ _id: q.examId, schoolId: req.session.school_id });
  if (!exam) return res.status(404).json({ error: 'Not found' });
  if (!(await canManageExam(req.session, exam))) {
    return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
  }
  await ExamQuestion.deleteOne({ _id: q._id });
  res.json({ ok: true });
});

// ---------- Question Bank ----------
// Reusable questions, owned by the school. A bank entry is copied into an
// ExamQuestion when picked, so later edits to the bank never alter a paper that
// students have already sat.

function validBankQuestion(body) {
  const errors = [];
  const text = String(body.questionText || '').trim();
  if (!text) errors.push('Question text is required.');
  const type = body.questionType || 'mcq';
  if (!['mcq', 'text'].includes(type)) errors.push('Unknown question type.');
  const options = Array.isArray(body.options) ? body.options.map(o => String(o)) : [];
  if (type === 'mcq') {
    if (options.length < 2) errors.push('A multiple-choice question needs at least two options.');
    const answer = String(body.correctAnswer ?? '').trim();
    const matchesText = options.some(o => o.trim().toLowerCase() === answer.toLowerCase());
    const matchesIndex = /^\d+$/.test(answer) && Number(answer) >= 0 && Number(answer) < options.length;
    if (!answer) errors.push('Select which option is correct.');
    else if (!matchesText && !matchesIndex) errors.push('The correct answer must match one of the options.');
    if (options.some(o => !o.trim())) errors.push('Every option needs text.');
  } else {
    // A text question is auto-graded, so without a model answer it can only ever
    // score zero. Say so at save time instead of after the exam.
    if (!String(body.correctAnswer ?? '').trim()) errors.push('A text question needs a model answer to grade against.');
  }
  const points = Number(body.points);
  if (!Number.isFinite(points) || points <= 0) errors.push('Points must be greater than zero.');
  if (body.declaredDifficulty && !['easy', 'medium', 'hard'].includes(body.declaredDifficulty)) {
    errors.push('Unknown difficulty.');
  }
  return { errors, text, type, options, points };
}

router.get('/question-bank', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const { subjectId, gradeLevel, search, tag, used, scope, subjectName } = req.query;
    // `scope=platform` browses the shared pool (item 17): every question any
    // school has shared, on top of this school's own bank.
    const platform = scope === 'platform';
    const filter = platform ? { shared: true } : { schoolId: req.session.school_id };
    if (gradeLevel) filter.gradeLevel = Number(gradeLevel);
    if (tag) filter.tags = tag;
    // `used=never` powers a "questions I have not used in a while" view, which
    // is the main reason to keep a bank at all.
    if (used === 'never') filter.timesUsed = 0;
    if (used === 'used') filter.timesUsed = { $gt: 0 };
    if (search) {
      // Escape the user's text before it becomes a regex, otherwise a stray
      // bracket turns a search into a pattern that fails or matches everything.
      const safe = String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.questionText = new RegExp(safe, 'i');
    }
    if (platform) {
      // Shared questions belong to another school, so their subjectId is not
      // ours to compare against. Match on the subject's name instead — the
      // curriculum names are the same everywhere — so a subject filter still
      // narrows the platform pool.
      if (subjectId) {
        const mine = await Subject.findById(subjectId).select('name');
        if (!mine) return res.json({ questions: [] });
        const safeName = mine.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const ids = await Subject.find({ name: new RegExp(`^${safeName}$`, 'i') }).select('_id');
        filter.subjectId = { $in: ids.map(s => s._id) };
      } else if (subjectName) {
        const safeName = String(subjectName).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const ids = await Subject.find({ name: new RegExp(`^${safeName}$`, 'i') }).select('_id');
        filter.subjectId = { $in: ids.map(s => s._id) };
      }
    } else if (subjectId) {
      filter.subjectId = subjectId;
    }
    let query = QuestionBank.find(filter)
      .sort({ lastUsedAt: -1, createdAt: -1 })
      .limit(200);
    // In the platform pool the subject id means nothing to the reader, so hand
    // back the name the school that wrote it uses.
    if (platform) query = query.populate('subjectId', 'name');
    const questions = await query;
    res.json({ questions, scope: platform ? 'platform' : 'school' });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Publish one question to the platform pool (item 17) and pull it back. A
// question is shared individually, never a whole school's bank.
router.post('/question-bank/:qid/share', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const question = await QuestionBank.findOne({ _id: req.params.qid, schoolId: req.session.school_id });
    if (!question) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session) && String(question.createdBy) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (!question.shared) {
      question.shared = true;
      question.sharedAt = new Date();
      question.sharedBy = String(req.session.name || req.session.username || '');
      await question.save();
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'question_bank_share', targetType: 'question_bank', targetId: String(question._id),
        details: { shared: true }
      });
    }
    res.json({ question });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/question-bank/:qid/share', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const question = await QuestionBank.findOne({ _id: req.params.qid, schoolId: req.session.school_id });
    if (!question) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session) && String(question.createdBy) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    if (question.shared) {
      question.shared = false;
      question.sharedAt = null;
      question.sharedBy = '';
      await question.save();
      await logAudit({
        schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
        action: 'question_bank_share', targetType: 'question_bank', targetId: String(question._id),
        details: { shared: false }
      });
    }
    res.json({ question });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/question-bank', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const { errors, text, type, options, points } = validBankQuestion(req.body);
    if (errors.length) return res.status(400).json({ error: errors[0], errors });
    const question = await QuestionBank.create({
      schoolId: req.session.school_id,
      subjectId: req.body.subjectId || null,
      gradeLevel: req.body.gradeLevel ? Number(req.body.gradeLevel) : null,
      academicYear: req.body.academicYear || '',
      semester: Number(req.body.semester) === 2 ? 2 : 1,
      questionText: text,
      questionType: type,
      options: type === 'mcq' ? options : [],
      correctAnswer: type === 'mcq' ? String(req.body.correctAnswer).trim() : String(req.body.correctAnswer || ''),
      points,
      declaredDifficulty: req.body.declaredDifficulty || 'medium',
      tags: Array.isArray(req.body.tags) ? req.body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [],
      createdBy: req.session.admin_id
    });
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'question_bank_add', targetType: 'question_bank', targetId: String(question._id),
      details: { questionType: type }
    });
    res.status(201).json({ question });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/question-bank/:qid', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const question = await QuestionBank.findOne({ _id: req.params.qid, schoolId: req.session.school_id });
    if (!question) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session) && String(question.createdBy) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    const merged = {
      questionText: req.body.questionText !== undefined ? req.body.questionText : question.questionText,
      questionType: req.body.questionType !== undefined ? req.body.questionType : question.questionType,
      options: req.body.options !== undefined ? req.body.options : question.options,
      correctAnswer: req.body.correctAnswer !== undefined ? req.body.correctAnswer : question.correctAnswer,
      points: req.body.points !== undefined ? req.body.points : question.points,
      declaredDifficulty: req.body.declaredDifficulty !== undefined ? req.body.declaredDifficulty : question.declaredDifficulty
    };
    const { errors, text, type, options, points } = validBankQuestion(merged);
    if (errors.length) return res.status(400).json({ error: errors[0], errors });
    question.questionText = text;
    question.questionType = type;
    question.options = type === 'mcq' ? options : [];
    question.correctAnswer = String(merged.correctAnswer).trim();
    question.points = points;
    question.declaredDifficulty = merged.declaredDifficulty;
    if (req.body.subjectId !== undefined) question.subjectId = req.body.subjectId || null;
    if (req.body.gradeLevel !== undefined) question.gradeLevel = req.body.gradeLevel ? Number(req.body.gradeLevel) : null;
    if (Array.isArray(req.body.tags)) {
      question.tags = req.body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12);
    }
    question.updatedAt = new Date();
    await question.save();
    res.json({ question });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/question-bank/:qid', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    // Deleting from the bank never touches papers that already copied it.
    const question = await QuestionBank.findOne({ _id: req.params.qid, schoolId: req.session.school_id });
    if (!question) return res.status(404).json({ error: 'Not found' });
    if (!isDirector(req.session) && String(question.createdBy) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'Forbidden' });
    }
    await QuestionBank.deleteOne({ _id: question._id });
    res.json({ ok: true });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Copy bank questions into an exam. Copies, not references, so the paper is
// frozen at this moment.
router.post('/exams/:id/questions/from-bank', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
    }
    const ids = Array.isArray(req.body.questionIds) ? req.body.questionIds : [];
    if (ids.length === 0) return res.status(400).json({ error: 'Select at least one question.' });
    if (ids.length > 100) return res.status(400).json({ error: 'Too many questions at once.' });

    // Own bank plus anything any school has shared (item 17): a shared question
    // is readable everywhere, so a gateway paper can be assembled from the
    // platform pool without copying it into this school first.
    const bankQuestions = await QuestionBank.find({
      _id: { $in: ids },
      $or: [{ schoolId: req.session.school_id }, { shared: true }]
    });
    if (bankQuestions.length === 0) return res.status(404).json({ error: 'None of those questions were found.' });

    const created = await ExamQuestion.insertMany(bankQuestions.map(b => ({
      examId: exam._id,
      questionText: b.questionText,
      questionType: b.questionType,
      options: b.options,
      correctAnswer: b.correctAnswer,
      // Honour a points override so one bank question can serve papers with
      // different weightings.
      points: Number(req.body.points) > 0 ? Number(req.body.points) : b.points,
      bankQuestionId: b._id
    })));

    // Track usage for the "never used" / "stale" views.
    await QuestionBank.updateMany(
      { _id: { $in: bankQuestions.map(b => b._id) } },
      { $inc: { timesUsed: 1 }, $set: { lastUsedAt: new Date() } }
    );

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'question_bank_import', targetType: 'exam', targetId: String(exam._id),
      details: { count: created.length }
    });
    res.status(201).json({ added: created.length, questions: created });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Push an authored question into the bank, so writing a good question once is
// enough. This is the main way the bank fills up in practice.
router.post('/exams/:id/questions/:qid/to-bank', requireAdmin, examAuthorOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can edit this exam.' });
    }
    const question = await ExamQuestion.findOne({ _id: req.params.qid, examId: exam._id });
    if (!question) return res.status(404).json({ error: 'Not found' });

    const tags = Array.isArray(req.body.tags) ? req.body.tags.map(t => String(t).trim()).filter(Boolean).slice(0, 12) : [];
    const bankQuestion = await QuestionBank.create({
      schoolId: req.session.school_id,
      subjectId: exam.subjectId || null,
      gradeLevel: exam.gradeLevel,
      academicYear: exam.academicYear || '',
      semester: exam.semester || 1,
      questionText: question.questionText,
      questionType: question.questionType,
      options: question.options,
      correctAnswer: question.correctAnswer,
      points: question.points,
      declaredDifficulty: req.body.declaredDifficulty || 'medium',
      tags,
      createdBy: req.session.admin_id
    });

    // Link back so the UI can show this question came from the bank.
    question.bankQuestionId = bankQuestion._id;
    await question.save();

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'question_bank_save', targetType: 'question_bank', targetId: String(bankQuestion._id),
      details: { fromExam: String(exam._id) }
    });
    res.status(201).json({ question: bankQuestion });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam item analytics ----------
router.get('/exams/:id/analytics', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    // Item analytics exposes every student's per-question answers, so the exam
    // has to be proven to belong to this school first. Without this check any
    // admin could read another school's exam by guessing an id.
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id }).select('_id title');
    if (!exam) return res.status(404).json({ error: 'Not found' });
    // Keep the reliability gate honest: a caller must not be able to lower the
    // bar to 1 submission and read unstable percentages as findings.
    const requested = Number(req.query.minSubmissions);
    const minSubmissions = Number.isFinite(requested) && requested > 0
      ? Math.max(MIN_SUBMISSIONS_FOR_ANALYTICS, Math.floor(requested))
      : MIN_SUBMISSIONS_FOR_ANALYTICS;
    const analytics = await computeItemAnalytics(req.params.id, { minSubmissions });
    if (!analytics) return res.status(404).json({ error: 'Not found' });
    res.json(analytics);
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam Results ----------
router.get('/exams/:id/results', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    const sessions = await ExamSession.find({ examId: exam._id, status: 'submitted' });
    const [students, questions, answerRows] = await Promise.all([
      Student.find({ schoolId: req.session.school_id, studentId: { $in: sessions.map(s => s.studentId) } }).select(SENSITIVE_EXCLUDE),
      ExamQuestion.find({ examId: exam._id }).select('_id').lean(),
      ExamAnswer.find({ sessionId: { $in: sessions.map(s => s._id) } }).select('questionId sessionId isCorrect').lean()
    ]);
    const passMark = await passMarkFor(req.session.school_id, exam.gradeLevel);
    const maxMarks = Number(exam.maxMarks) > 0 ? Number(exam.maxMarks) : 10;
    // Pass rules are stored as a percentage of the paper. The print sheet shows
    // the raw threshold too (80% of a 10-mark paper is 8, of 50 is 40).
    const passMarkRaw = Math.round(((Number(passMark) * maxMarks) / 100) * 100) / 100;
    const questionCount = questions.length;
    const questionIds = new Set(questions.map(q => String(q._id)));
    const correctBySession = new Map();
    for (const a of answerRows) {
      // Ignore answers left behind for questions removed from the paper, so the
      // count can never exceed the visible question total.
      if (!questionIds.has(String(a.questionId))) continue;
      const key = String(a.sessionId);
      const prev = correctBySession.get(key) || { count: 0, seen: 0 };
      prev.count += a.isCorrect ? 1 : 0;
      prev.seen += 1;
      correctBySession.set(key, prev);
    }
    const studentMap = {};
    students.forEach(s => studentMap[s.studentId] = s);
    const results = sessions.map(s => {
      const st = studentMap[s.studentId] || null;
      const name = st ? `${st.firstName} ${st.lastName}` : s.studentId;
      const answerTally = correctBySession.get(String(s._id));
      // Keep the nested session/student objects for older consumers while also
      // exposing the flat row shape the results tables render. Returning only
      // one shape is what left those tables blank for every staff role.
      return {
        session: s,
        student: st,
        name,
        sessionId: s._id,
        studentId: s.studentId,
        studentName: name,
        grade: st ? st.grade : null,
        section: st ? st.section || '' : '',
        status: s.status,
        score: s.score,
        // null (not 0) when a legacy submitted session predates stored answers.
        correctCount: answerTally ? answerTally.count : null,
        questionCount,
        submittedAt: s.endTime || null,
        startedAt: s.startTime || null,
        cheatFlags: Number(s.cheatFlags) || 0
      };
    });
    res.json({ exam, results, passMark, passMarkRaw, maxMarks, questionCount });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam Results Release ----------
router.put('/exams/:id/results-release', requireAdmin, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });

    const canRelease = isDirector(req.session)
      || String(exam.createdBy) === String(req.session.admin_id)
      || (isSubjectTeacher(req.session) && exam.subjectId
          && await TeacherAssignment.findOne({ adminId: req.session.admin_id, assignmentType: 'subject', subjectId: exam.subjectId, schoolId: req.session.school_id }))
      || (isHomeroomTeacher(req.session) && Number(req.session.homeroom_grade) === Number(exam.gradeLevel));
    if (!canRelease) return res.status(403).json({ error: 'Forbidden' });

    const { releaseDate } = req.body;
    if (releaseDate === null || releaseDate === '') {
      exam.resultsReleasedAt = null;
    } else {
      const d = new Date(releaseDate);
      if (isNaN(d.getTime())) return res.status(400).json({ error: 'Invalid date.' });
      exam.resultsReleasedAt = d;
    }
    await exam.save();
    res.json({ exam });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam Live Monitoring ----------
// Realtime board for an exam: every participant + live score, answered count,
// cheat events, elapsed. Works for both in-progress and submitted sessions.
router.get('/exams/:id/live', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Not found' });
    const { computeLiveBoard } = require('../services/examLive');
    const board = await computeLiveBoard(exam._id);
    const active = board.filter(r => r.status === 'in_progress');
    res.json({
      exam: { _id: exam._id, title: exam.title, gradeLevel: exam.gradeLevel, durationMinutes: exam.durationMinutes, status: exam.status, subjectId: exam.subjectId },
      board,
      counts: {
        total: board.length,
        inProgress: active.length,
        submitted: board.filter(r => r.status === 'submitted').length,
        withViolations: board.filter(r => r.cheatFlags > 0).length,
        evidenceCount: board.reduce((n, r) => n + (r.cheatEvents || []).filter(ev => ev.evidenceUrl).length, 0)
      }
    });
  } catch (err) {
    console.error('[admin.js] live error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Admin flags a specific student/session for a live-displayed violation or note
// (e.g. the invigilator saw them using another app).
router.post('/exams/:id/live/flag', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const { sessionId, note } = req.body;
    const session = await ExamSession.findById(sessionId);
    if (!session) return res.status(404).json({ error: 'Session not found' });
    const exam = await Exam.findOne({ _id: session.examId, schoolId: req.session.school_id });
    if (!exam) return res.status(403).json({ error: 'Forbidden' });
    session.cheatFlags = (session.cheatFlags || 0) + 1;
    session.cheatEvents.push({
      type: 'admin_flag',
      source: 'admin',
      at: new Date(),
      total: session.cheatFlags,
      detail: note || '',
      by: req.session.username
    });
    await session.save();
    logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'exam_proctor_flag', targetType: 'exam_session', targetId: String(session._id),
      details: { examId: String(session.examId), studentId: session.studentId, note: note || '' }
    });
    // Let every open invigilator board refresh immediately instead of waiting
    // for its next poll.
    try {
      const { notifyAdmins } = require('../ws');
      notifyAdmins(String(req.session.school_id), {
        type: 'exam_live_update',
        examId: String(session.examId),
        sessionId: String(session._id),
        studentId: session.studentId,
        flags: session.cheatFlags
      });
    } catch { /* realtime is best-effort */ }
    res.json({ ok: true, cheatFlags: session.cheatFlags });
  } catch (err) {
    console.error('[admin.js] live flag error', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Exam Session Detail (admin/teacher sees chosen + correct per question) ----------
router.get('/exams/results/:sessionId', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const session = await ExamSession.findById(req.params.sessionId);
    if (!session) return res.status(404).json({ error: 'Not found' });
    const exam = await Exam.findOne({ _id: session.examId, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: session.studentId }).select(SENSITIVE_EXCLUDE);
    const questions = await ExamQuestion.find({ examId: exam._id });
    const answers = await ExamAnswer.find({ sessionId: session._id });
    const answerMap = {};
    answers.forEach(a => answerMap[String(a.questionId)] = a);

    const resolveMcqText = (q, raw) => {
      const text = String(raw == null ? '' : raw).trim();
      if (!text) return '';
      if (q.questionType === 'text') return text;
      const opts = q.options || [];
      const exact = opts.find(o => String(o).trim() === text);
      if (exact !== undefined) return String(exact);
      if (/^\d+$/.test(text)) {
        const idx = Number(text);
        if (idx >= 0 && idx < opts.length) return String(opts[idx]);
      }
      return text;
    };

    const review = questions.map(q => {
      const opts = q.options || [];
      const correctRaw = String(q.correctAnswer || '').trim();
      let correctIdx = opts.findIndex(o => String(o).trim() === correctRaw);
      if (correctIdx < 0 && /^\d+$/.test(correctRaw) && Number(correctRaw) < opts.length) {
        correctIdx = Number(correctRaw);
      }
      const ans = answerMap[String(q._id)];
      const myRaw = ans ? String(ans.studentAnswer).trim() : '';
      let myIdx = /^\d+$/.test(myRaw) ? Number(myRaw) : opts.findIndex(o => String(o).trim() === myRaw);
      return {
        question: q,
        myAnswer: ans ? ans.studentAnswer : '',
        myAnswerIndex: myIdx,
        correctAnswerIndex: correctIdx,
        isCorrect: ans ? ans.isCorrect : false,
        pointsEarned: ans ? ans.pointsEarned : 0
      };
    });

    // Flat per-question rows for the answer-review panels. The review array
    // above stays intact for pages that render the options themselves.
    const answerList = questions.map(q => {
      const ans = answerMap[String(q._id)];
      const myRaw = ans ? ans.studentAnswer : '';
      return {
        questionId: q._id,
        questionText: q.questionText,
        questionType: q.questionType,
        options: q.options || [],
        studentAnswer: resolveMcqText(q, myRaw),
        correctAnswer: resolveMcqText(q, q.correctAnswer),
        isCorrect: ans ? ans.isCorrect : false,
        pointsEarned: ans ? ans.pointsEarned : 0,
        points: q.points || 0
      };
    });

    res.json({ exam, student, session, review, answers: answerList });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Proctoring reports (report-only; staff review, never auto-fail) ----------

function csvCell(v) {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function proctorQuery(req) {
  const q = { schoolId: req.session.school_id };
  const { examId, studentId, from, to, type, source } = req.query;
  if (examId && mongoose.Types.ObjectId.isValid(String(examId))) q.examId = examId;
  if (studentId) q.studentId = String(studentId);
  if (from || to) {
    const range = {};
    if (from) { const d = new Date(from); if (!isNaN(d.getTime())) range.$gte = d; }
    if (to) { const d = new Date(to); if (!isNaN(d.getTime())) range.$lte = d; }
    if (Object.keys(range).length) q.startTime = range;
  }
  // Only sessions that actually recorded something -- an empty sitting is not a
  // proctoring record, and including them drowns the report.
  q['cheatEvents.0'] = { $exists: true };
  // Filter by event type/source at the DB level using the element-match form so
  // the paginated session set is the set that truly has a matching event.
  if (type && Object.prototype.hasOwnProperty.call(PROCTOR_EVENT_TYPES, String(type))) {
    q.cheatEvents = { $elemMatch: { type: String(type), ...(source ? { source: String(source) } : {}) } };
  } else if (source) {
    q.cheatEvents = { $elemMatch: { source: String(source) } };
  }
  return { q, type: type ? String(type) : '', source: source ? String(source) : '' };
}

async function proctorNameMaps(schoolId, sessions) {
  const examIds = [...new Set(sessions.map(s => String(s.examId)))];
  const studentIds = [...new Set(sessions.map(s => s.studentId))];
  const [exams, students] = await Promise.all([
    Exam.find({ _id: { $in: examIds }, schoolId }).select('title gradeLevel').lean(),
    Student.find({ schoolId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
  ]);
  const examMap = {}; exams.forEach(e => { examMap[String(e._id)] = e; });
  const nameMap = {}; students.forEach(s => { nameMap[s.studentId] = s; });
  return { examMap, nameMap };
}

function flattenProctorEvents(sessions, examMap, nameMap, type, source) {
  const events = [];
  for (const s of sessions) {
    const ex = examMap[String(s.examId)];
    const st = nameMap[s.studentId];
    for (const raw of (s.cheatEvents || [])) {
      const e = serializeProctorEvent(raw);
      if (e.evidenceFile) {
        e.evidenceUrl = `/api/exams/proctor/evidence/${s._id}/${encodeURIComponent(e.evidenceFile)}`;
      }
      if (type && e.type !== type) continue;
      if (source && e.source !== source) continue;
      events.push({
        ...e,
        sessionId: String(s._id),
        examId: String(s.examId),
        examTitle: ex ? ex.title : '',
        studentId: s.studentId,
        name: st ? `${st.firstName} ${st.lastName}` : s.studentId,
        grade: st ? st.grade : null,
        section: st ? st.section : ''
      });
    }
  }
  events.sort((a, b) => new Date(b.at) - new Date(a.at));
  return events;
}

// Per-exam proctoring report: every sitting for one paper, worst first, with the
// full event timeline attached.
router.get('/exams/:id/proctor-report', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(String(req.params.id))) {
      return res.status(400).json({ error: 'Invalid exam id' });
    }
    const exam = await Exam.findOne({ _id: req.params.id, schoolId: req.session.school_id })
      .select('title gradeLevel proctorEnabled requireProctorExtension subjectId');
    if (!exam) return res.status(404).json({ error: 'Not found' });

    const sessions = await ExamSession.find({ examId: exam._id, schoolId: req.session.school_id })
      .sort({ cheatFlags: -1, startTime: -1 }).lean();
    const { nameMap } = await proctorNameMaps(req.session.school_id, sessions);

    const rows = sessions.map(s => {
      const st = nameMap[s.studentId];
      const events = (s.cheatEvents || []).map((raw) => {
        const e = serializeProctorEvent(raw);
        if (e.evidenceFile) {
          e.evidenceUrl = `/api/exams/proctor/evidence/${s._id}/${encodeURIComponent(e.evidenceFile)}`;
        }
        return e;
      });
      const byType = {};
      events.forEach(e => { byType[e.type] = (byType[e.type] || 0) + 1; });
      return {
        sessionId: String(s._id),
        studentId: s.studentId,
        name: st ? `${st.firstName} ${st.lastName}` : s.studentId,
        grade: st ? st.grade : null,
        section: st ? st.section : '',
        status: s.status,
        score: s.score,
        cheatFlags: s.cheatFlags || 0,
        extensionSeen: !!s.proctorExtensionSeen,
        extensionVersion: s.proctorExtensionVersion || '',
        monitoringConsentAt: s.monitoringConsentAt || null,
        startTime: s.startTime,
        lastEventAt: events.length ? events[events.length - 1].at : null,
        byType,
        events
      };
    });

    const summary = {
      sessions: rows.length,
      withViolations: rows.filter(r => r.cheatFlags > 0).length,
      totalEvents: rows.reduce((n, r) => n + r.events.length, 0),
      withoutExtension: exam.requireProctorExtension ? rows.filter(r => !r.extensionSeen).length : 0
    };

    logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'proctor_report_view', targetType: 'exam', targetId: String(exam._id),
      details: { sessions: summary.sessions, totalEvents: summary.totalEvents }
    });

    res.json({
      exam: {
        _id: exam._id, title: exam.title, gradeLevel: exam.gradeLevel, subjectId: exam.subjectId,
        proctorEnabled: exam.proctorEnabled !== false,
        requireProctorExtension: !!exam.requireProctorExtension
      },
      sessions: rows,
      summary
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// School-wide proctoring report. Sessions are paginated; the flattened event
// timeline for the returned page is included so a reviewer can read it straight
// through.
router.get('/proctor-report', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const { q, type, source } = proctorQuery(req);
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(req.query.limit, 10) || 50));

    const total = await ExamSession.countDocuments(q);
    const sessions = await ExamSession.find(q)
      .sort({ startTime: -1 }).skip((page - 1) * limit).limit(limit).lean();
    const { examMap, nameMap } = await proctorNameMaps(req.session.school_id, sessions);
    const events = flattenProctorEvents(sessions, examMap, nameMap, type, source);

    logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'proctor_report_view', targetType: 'school', targetId: String(req.session.school_id),
      details: { page, returned: sessions.length, types: Object.keys(PROCTOR_EVENT_TYPES).length }
    });

    res.json({ page, limit, total, returned: sessions.length, events });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// CSV export of the same report. Capped so a huge export cannot exhaust memory,
// and only the columns that are meaningful when read in a spreadsheet.
router.get('/proctor-report.csv', requireAdmin, academicDataOnly, async (req, res) => {
  try {
    const { q, type, source } = proctorQuery(req);
    const MAX_SESSIONS = 5000;
    const sessions = await ExamSession.find(q)
      .sort({ startTime: -1 }).limit(MAX_SESSIONS).lean();
    const { examMap, nameMap } = await proctorNameMaps(req.session.school_id, sessions);
    const events = flattenProctorEvents(sessions, examMap, nameMap, type, source);

    logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'proctor_report_export', targetType: 'school', targetId: String(req.session.school_id),
      details: { rows: events.length }
    });

    const header = ['at', 'exam', 'studentId', 'name', 'grade', 'section', 'event', 'label', 'severity', 'source', 'durationMs', 'keyCombo', 'url', 'pageTitle', 'detail', 'by'];
    const lines = [header.join(',')];
    for (const e of events) {
      lines.push([
        e.at ? new Date(e.at).toISOString() : '',
        e.examTitle, e.studentId, e.name, e.grade, e.section,
        e.type, e.label, e.severity, e.source, e.durationMs || '',
        e.keyCombo, e.url, e.title, e.detail, e.by
      ].map(csvCell).join(','));
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="proctor-report.csv"');
    res.send('\uFEFF' + lines.join('\r\n'));
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/send-warning', requireAdmin, async (req, res) => {
  const [students, staff] = await Promise.all([
    Student.find({ schoolId: req.session.school_id }).select('firstName lastName studentId grade section'),
    Admin.find({ schoolId: req.session.school_id }).select('fullName username role _id')
  ]);
  res.json({ students, staff });
});

router.post('/send-warning', requireAdmin, async (req, res) => {
  const { targetType = 'student', studentId, staffId, level, message, reason } = req.body;
  try {
    if (targetType === 'staff') {
      if (!staffId) return res.status(400).json({ error: 'staffId is required' });
      const staff = await Admin.findOne({ schoolId: req.session.school_id, _id: staffId });
      if (!staff) return res.status(404).json({ error: 'Staff not found' });
      const warning = await StaffWarning.create({
        schoolId: req.session.school_id,
        recipientId: String(staff._id),
        recipientRole: staff.role,
        level: level || 'Soft',
        message: message || 'Warning issued.',
        reason: reason || '',
        issuedBy: String(req.session.admin_id),
        issuedByName: req.session.full_name || req.session.username || 'Admin'
      });
      const staffBase = staffWorkspaceBase(staff.role);
      await notifyUser({
        schoolId: req.session.school_id,
        userType: 'admin',
        userId: String(staff._id),
        email: staff.email || '',
        category: 'general',
        type: 'warning',
        title: 'New warning',
        content: message || 'You have received a new warning.',
        link: `${staffBase}/profile`
      });
      await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'send_warning', targetType: 'staff', targetId: String(staff._id), details: { level } });
      return res.json({ warning, targetType: 'staff' });
    }
    if (!studentId) return res.status(400).json({ error: 'studentId is required' });
    const student = await Student.findOne({ schoolId: req.session.school_id, studentId });
    if (!student) return res.status(404).json({ error: 'Student not found' });
    const warning = await StudentWarning.create({
      schoolId: req.session.school_id,
      studentId,
      level: level || 'Soft',
      message: message || 'Warning issued.',
      reason: reason || '',
      issuedBy: String(req.session.admin_id),
      issuedByName: req.session.full_name || req.session.username || 'Admin'
    });
    const marks = await Mark.find({ schoolId: req.session.school_id, studentId });
    const avg = marks.length ? marks.reduce((a, m) => a + m.score, 0) / marks.length : null;
    try {
      await notifyUser({
        schoolId: req.session.school_id,
        userType: 'student',
        userId: studentId,
        email: student.email || '',
        category: 'general',
        type: 'warning',
        title: 'New warning',
        content: message || 'You have received a new warning.',
        link: '/student/profile'
      });
    } catch (e) {
      console.error('[admin.js] student warning notify failed:', e.message);
    }
    await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'send_warning', targetType: 'student', targetId: studentId, details: { level, avg } });
    res.json({ warning, studentAverage: avg, targetType: 'student' });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Behavior ----------
router.get('/behavior', requireAdmin, async (req, res) => {
  const { studentId } = req.query;
  try {
    const student = studentId ? await Student.findOne({ schoolId: req.session.school_id, studentId }) : null;
    const events = studentId ? await BehaviorEvent.find({ schoolId: req.session.school_id, studentId }).sort({ createdAt: -1 }) : [];
    const warnings = studentId ? await StudentWarning.find({ schoolId: req.session.school_id, studentId }).sort({ sentAt: -1 }) : [];
    const sessions = studentId ? await ExamSession.find({ schoolId: req.session.school_id, studentId }).sort({ createdAt: -1 }) : [];
    const flaggedChats = studentId ? await Message.find({ schoolId: req.session.school_id, senderIdentifier: studentId, isFlagged: true }).sort({ createdAt: -1 }) : [];
    res.json({ student, events, warnings, sessions, flaggedChats });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Settings ----------
// Director audit centre.
//
// The old endpoint returned a fixed window with raw details and resolved names by
// falling back to `actorId`, which is a username for family accounts and a student
// id for students. This version keeps the same route but:
//   * enforces the existing audit.view capability (directors only by default),
//   * scopes every query to the caller's school,
//   * supports server-side search/category/actor/read-write filters and pagination,
//   * returns exact period counts for the summary cards,
//   * redacts credentials and unnecessary identifiers before anything reaches the
//     browser, including inside nested metadata,
//   * renders unknown actions safely instead of requiring a release first.
// Platform owners keep their separate cross-school trail at /api/superadmin/audit.
const AUDIT_LIMITS = new global.Set([10, 25, 50, 100]);
const AUDIT_CLASSIFICATIONS = new global.Set(['all', 'change', 'read', 'denied']);

function auditDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

function combineAuditConditions(conditions) {
  if (!conditions.length) return {};
  if (conditions.length === 1) return conditions[0];
  return { $and: conditions };
}

router.get('/audit', requireAdmin, requirePermission(PERMISSIONS.AUDIT_VIEW), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = AUDIT_LIMITS.has(requestedLimit) ? requestedLimit : 25;

    const category = String(req.query.category || '').trim();
    if (category && !CATEGORY_LABELS[category]) {
      return res.status(400).json({ error: 'Unknown activity category.' });
    }
    const classification = String(req.query.classification || 'all').trim();
    if (!AUDIT_CLASSIFICATIONS.has(classification)) {
      return res.status(400).json({ error: 'Unknown activity classification.' });
    }
    const action = String(req.query.action || '').trim();
    if (action && !/^[A-Za-z0-9_.-]{1,120}$/.test(action)) {
      return res.status(400).json({ error: 'Invalid activity type.' });
    }
    const q = String(req.query.q || '').trim().slice(0, 120);

    let actorId = '';
    let actorType = String(req.query.actorType || '').trim();
    if (actorType && !ACTOR_TYPE_LABELS[actorType]) {
      return res.status(400).json({ error: 'Unknown actor type.' });
    }
    const actor = String(req.query.actor || '').trim();
    if (actor.startsWith('staff:')) {
      actorId = actor.slice('staff:'.length);
      if (!mongoose.Types.ObjectId.isValid(actorId)) {
        return res.status(400).json({ error: 'Invalid actor.' });
      }
      actorType = '';
    } else if (actor.startsWith('type:')) {
      actorType = actor.slice('type:'.length);
      if (!ACTOR_TYPE_LABELS[actorType]) {
        return res.status(400).json({ error: 'Unknown actor type.' });
      }
      actorId = '';
    } else if (actor) {
      return res.status(400).json({ error: 'Invalid actor filter.' });
    }

    const range = {};
    const from = auditDate(req.query.from);
    const to = auditDate(req.query.to);
    if (from === undefined || to === undefined) {
      return res.status(400).json({ error: 'Invalid date range.' });
    }
    if (from && to && from > to) {
      return res.status(400).json({ error: 'The start date must be before the end date.' });
    }
    if (from || to) {
      if (from) range.$gte = from;
      if (to) range.$lte = to;
    } else if (req.query.days !== undefined && req.query.days !== '') {
      const span = Number(req.query.days);
      if (!Number.isFinite(span) || span < 1 || span > 365) {
        return res.status(400).json({ error: 'Date range must be between 1 and 365 days.' });
      }
      range.$gte = new Date(Date.now() - Math.round(span) * 86400000);
    }

    // Aggregation pipelines do not get Mongoose's normal query casting, so the
    // school id has to be an ObjectId here or the period facets silently match
    // nothing while the list (which does cast) looks correct.
    const schoolObjectId = mongoose.Types.ObjectId.isValid(String(schoolId))
      ? new mongoose.Types.ObjectId(String(schoolId))
      : schoolId;
    const summaryConditions = [{ schoolId: schoolObjectId }];
    if (Object.keys(range).length) summaryConditions.push({ createdAt: range });

    const listConditions = [...summaryConditions];
    if (actorId) listConditions.push({ actorId });
    else if (actorType) listConditions.push({ actorType });

    if (q) {
      const rx = new RegExp(escapeRegex(q), 'i');
      const matchedAdmins = await Admin.find({ schoolId, $or: [{ fullName: rx }, { username: rx }] })
        .select('_id').limit(100).lean();
      const actionNames = searchActionNames(q);
      const targetTypes = searchTargetTypes(q);
      const actorTypes = searchActorTypes(q);
      listConditions.push({
        $or: [
          { action: rx },
          { targetType: rx },
          { action: { $in: actionNames } },
          { targetType: { $in: targetTypes } },
          { actorType: { $in: actorTypes } },
          { actorId: { $in: matchedAdmins.map((a) => String(a._id)) } }
        ]
      });
    }

    if (action) listConditions.push({ action });
    if (category) {
      const condition = categoryCondition(category);
      if (condition) listConditions.push(condition);
    }
    if (classification !== 'all') {
      const condition = classificationCondition(classification);
      if (condition) listConditions.push(condition);
    }

    const summaryFilter = combineAuditConditions(summaryConditions);
    const listFilter = combineAuditConditions(listConditions);

    // One aggregation returns every summary count plus the facets the toolbar
    // needs. The counts cover the selected period (not the current text search),
    // which is what the cards label themselves as.
    const [facets = {}] = await AuditLog.aggregate([
      { $match: summaryFilter },
      {
        $facet: {
          total: [{ $count: 'value' }],
          changes: [{ $match: changeCondition() }, { $count: 'value' }],
          reads: [{ $match: readCondition() }, { $count: 'value' }],
          accounts: [{ $match: categoryCondition('accounts') }, { $count: 'value' }],
          denied: [{ $match: deniedCondition() }, { $count: 'value' }],
          ai: [{ $match: categoryCondition('ai') }, { $count: 'value' }],
          actionCounts: [{ $group: { _id: '$action', count: { $sum: 1 } } }],
          actorCounts: [
            { $group: { _id: { type: '$actorType', id: '$actorId' }, count: { $sum: 1 } } },
            { $sort: { count: -1, '_id.type': 1 } },
            { $limit: 300 }
          ]
        }
      }
    ]);

    const countOf = (rows) => (Array.isArray(rows) && rows[0] ? rows[0].value : 0);
    const summary = {
      total: countOf(facets.total),
      changes: countOf(facets.changes),
      reads: countOf(facets.reads),
      accounts: countOf(facets.accounts),
      denied: countOf(facets.denied),
      ai: countOf(facets.ai)
    };

    const actionCounts = facets.actionCounts || [];
    const actorCounts = facets.actorCounts || [];

    const total = await AuditLog.countDocuments(listFilter);
    const pages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, pages);

    const entries = await AuditLog.find(listFilter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const staffIds = Array.from(new global.Set([
      ...actorCounts
        .filter((row) => row && row._id && STAFF_ACTOR_TYPES.has(row._id.type) && mongoose.Types.ObjectId.isValid(String(row._id.id || '')))
        .map((row) => String(row._id.id)),
      ...entries
        .filter((row) => STAFF_ACTOR_TYPES.has(row.actorType) && mongoose.Types.ObjectId.isValid(String(row.actorId || '')))
        .map((row) => String(row.actorId)),
      ...(actorId && mongoose.Types.ObjectId.isValid(actorId) ? [actorId] : [])
    ]));
    const staff = staffIds.length
      ? await Admin.find({ _id: { $in: staffIds }, schoolId }).select('fullName role').lean()
      : [];
    const staffById = Object.fromEntries(staff.map((row) => [String(row._id), row]));

    const actorOptionsByValue = new global.Map();
    function addActorOption(value, label, role, count) {
      if (!value) return;
      const existing = actorOptionsByValue.get(value);
      if (existing) {
        existing.count += count;
        if (!existing.role && role) existing.role = role;
        return;
      }
      actorOptionsByValue.set(value, { value, label: label || 'Unknown actor', role: role || '', count });
    }

    for (const row of actorCounts) {
      const type = String((row._id && row._id.type) || 'system');
      const id = String((row._id && row._id.id) || '');
      const count = Number(row.count) || 0;
      if (STAFF_ACTOR_TYPES.has(type) && mongoose.Types.ObjectId.isValid(id)) {
        const person = staffById[id];
        addActorOption(
          `staff:${id}`,
          person ? (person.fullName || 'Unnamed staff member') : 'Former staff account',
          person ? (ROLE_LABELS[person.role] || person.role || '') : '',
          count
        );
      } else {
        addActorOption(`type:${type}`, ACTOR_TYPE_LABELS[type] || 'Other actor', '', count);
      }
    }
    if (actorId) {
      const person = staffById[actorId];
      addActorOption(
        `staff:${actorId}`,
        person ? (person.fullName || 'Unnamed staff member') : 'Selected staff account',
        person ? (ROLE_LABELS[person.role] || person.role || '') : '',
        0
      );
    }
    if (actorType) addActorOption(`type:${actorType}`, ACTOR_TYPE_LABELS[actorType] || 'Other actor', '', 0);
    const actorOptions = [...actorOptionsByValue.values()]
      .sort((a, b) => (b.count - a.count) || a.label.localeCompare(b.label));

    const actionOptions = actionCounts.map((row) => {
      const value = String(row._id || '');
      const described = describeAction(value, /^bnexusai\./i.test(value) ? 'ai' : 'admin', {});
      return { value, label: described.label, category: described.category, count: Number(row.count) || 0 };
    }).sort((a, b) => a.label.localeCompare(b.label));
    if (action && !actionOptions.some((option) => option.value === action)) {
      const described = describeAction(action, /^bnexusai\./i.test(action) ? 'ai' : 'admin', {});
      actionOptions.push({ value: action, label: described.label, category: described.category, count: 0 });
    }

    const categoryTotals = new global.Map();
    for (const row of actionCounts) {
      const value = String(row._id || '');
      const described = describeAction(value, /^bnexusai\./i.test(value) ? 'ai' : 'admin', {});
      categoryTotals.set(described.category, (categoryTotals.get(described.category) || 0) + (Number(row.count) || 0));
    }
    const categoryOptions = Object.entries(CATEGORY_LABELS)
      .filter(([value]) => categoryTotals.get(value) > 0)
      .map(([value, label]) => ({ value, label, count: categoryTotals.get(value) }));
    if (category && !categoryOptions.some((option) => option.value === category)) {
      categoryOptions.push({ value: category, label: CATEGORY_LABELS[category], count: 0 });
    }

    const studentTargets = Array.from(new global.Set(entries
      .filter((row) => row.targetType === 'student' && row.targetId)
      .map((row) => String(row.targetId))));
    const staffTargets = Array.from(new global.Set(entries
      .filter((row) => ['admin', 'teacher', 'staff'].includes(row.targetType) && mongoose.Types.ObjectId.isValid(String(row.targetId || '')))
      .map((row) => String(row.targetId))));
    const [targetStudents, targetStaff] = await Promise.all([
      studentTargets.length
        ? Student.find({ schoolId, studentId: { $in: studentTargets } }).select('firstName lastName studentId').lean()
        : [],
      staffTargets.length
        ? Admin.find({ schoolId, _id: { $in: staffTargets } }).select('fullName').lean()
        : []
    ]);
    const studentNameById = Object.fromEntries(targetStudents.map((row) => [String(row.studentId), `${row.firstName || ''} ${row.lastName || ''}`.trim()]));
    const targetStaffNameById = Object.fromEntries(targetStaff.map((row) => [String(row._id), row.fullName || '']));

    const serialized = entries.map((row) => {
      const person = staffById[String(row.actorId)] || {};
      let targetName = '';
      if (row.targetType === 'student') targetName = studentNameById[String(row.targetId)] || '';
      if (['admin', 'teacher', 'staff'].includes(row.targetType)) targetName = targetStaffNameById[String(row.targetId)] || '';
      if (row.targetType === 'profile') targetName = 'Own profile';
      return serializeAuditEntry(row, {
        actorName: person.fullName || '',
        actorRole: person.role ? (ROLE_LABELS[person.role] || person.role) : '',
        targetName
      });
    });

    res.json({
      entries: serialized,
      total,
      page,
      limit,
      pages,
      summary,
      actions: actionOptions,
      actors: actorOptions,
      categories: categoryOptions,
      generatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// One settings write touches two things: the school's last-saved stamp and the
// activity trail. Neither may fail the configuration save itself, so this helper
// reports but swallows its own errors.
async function recordSettingsChange(req, section, details = {}) {
  const at = new Date();
  const schoolId = req.session.school_id;
  try {
    await School.updateOne({ _id: schoolId }, { $set: { settingsUpdatedAt: at } });
  } catch (err) {
    console.error('[admin.js] settings timestamp failed:', err.message);
  }
  try {
    await logAudit({
      schoolId,
      actorType: req.session.role || 'admin',
      actorId: String(req.session.admin_id || ''),
      action: 'settings_update',
      targetType: 'settings',
      targetId: section,
      details: { section, ...details }
    });
  } catch (err) {
    console.error('[admin.js] settings audit failed:', err.message);
  }
  return at;
}

// ---------- Per-school AI provider settings ----------
// Director-only: a school key spends that school's credits, so teachers and the
// academic coordinator can neither read nor change it. The plaintext key only
// ever travels in the PUT/test body; every response carries the last four
// characters and nothing else.
function publicAISettings(saved) {
  return {
    enabled: !!(saved && saved.enabled),
    provider: (saved && saved.provider) || '',
    model: (saved && saved.model) || '',
    baseUrl: (saved && saved.baseUrl) || '',
    apiKeySet: !!(saved && saved.apiKeyEnc),
    apiKeyLast4: (saved && saved.apiKeyLast4) || '',
    lastTestedAt: (saved && saved.lastTestedAt) || null,
    lastTestStatus: (saved && saved.lastTestStatus) || '',
    lastTestMessage: (saved && saved.lastTestMessage) || ''
  };
}

function publicResolvedProvider(resolved) {
  if (!resolved) return null;
  return {
    source: resolved.source,
    provider: resolved.provider,
    label: resolved.label,
    model: resolved.model
  };
}

// A key is never sent over plain HTTP to a remote host. Localhost stays usable
// for a gateway running on the same school server.
function allowedProviderBaseUrl(value) {
  let url;
  try { url = new URL(String(value)); } catch { return false; }
  if (url.protocol === 'https:') return true;
  return url.protocol === 'http:'
    && ['localhost', '127.0.0.1', '::1', '[::1]'].includes(url.hostname);
}

function aiProviderError(res, field, message) {
  return res.status(400).json({ error: message, field });
}

router.get('/settings/ai', requireDirector, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const saved = await getSchoolAISetting(schoolId, { fresh: true });
    const effective = await resolveAIProvider({ schoolId });
    res.json({
      providers: publicProviderCatalog(),
      settings: publicAISettings(saved),
      effective: publicResolvedProvider(effective),
      fallback: publicResolvedProvider(platformProvider()),
      ollama: { model: DEFAULT_OLLAMA_MODEL }
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/settings/ai', requireDirector, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const body = req.body || {};
    const saved = await SchoolAISetting.findOne({ schoolId });
    const provider = typeof body.provider === 'string' ? body.provider.trim() : (saved?.provider || 'openai');
    if (!PROVIDER_IDS.includes(provider)) {
      return aiProviderError(res, 'provider', 'Choose a supported AI provider.');
    }
    const meta = providerMeta(provider);
    const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : (saved?.baseUrl || '');
    if (baseUrl && !allowedProviderBaseUrl(baseUrl)) {
      return aiProviderError(res, 'baseUrl', 'Use an https URL (http is only allowed for localhost).');
    }
    if (meta.requiresBaseUrl && !baseUrl) {
      return aiProviderError(res, 'baseUrl', 'A custom provider needs its base URL.');
    }
    const enabled = body.enabled === true;
    const sameProvider = !!saved && saved.provider === provider;
    const typedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const hasSavedKey = sameProvider && !!(saved && saved.apiKeyEnc) && !!decryptSecret(saved.apiKeyEnc);
    if (enabled && !typedKey && !hasSavedKey) {
      return aiProviderError(res, 'apiKey', `Enter an API key for ${meta.label}.`);
    }
    if (sameProvider === false && !typedKey && enabled) {
      return aiProviderError(res, 'apiKey', 'Enter the API key for the new provider.');
    }

    const modelInput = typeof body.model === 'string' ? body.model.trim() : '';
    let model = modelInput;
    if (!model) {
      // Switching provider must not carry the old provider's model over.
      model = sameProvider ? (saved.model || meta.defaultModel) : meta.defaultModel;
    }

    const row = saved || new SchoolAISetting({ schoolId });
    row.provider = provider;
    row.enabled = enabled;
    row.model = model;
    row.baseUrl = baseUrl;
    if (typedKey) {
      row.apiKeyEnc = encryptSecret(typedKey);
      row.apiKeyLast4 = last4(typedKey);
      // A key re-entered for a new provider invalidates the old test receipt.
      row.lastTestedAt = null;
      row.lastTestStatus = '';
      row.lastTestMessage = '';
    }
    await row.save();
    invalidateSchoolSetting(schoolId);
    res.json({ ok: true, settings: publicAISettings(row), savedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/settings/ai/test', requireDirector, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const body = req.body || {};
    const saved = await SchoolAISetting.findOne({ schoolId });
    const provider = typeof body.provider === 'string' && body.provider.trim()
      ? body.provider.trim()
      : (saved?.provider || 'openai');
    if (!PROVIDER_IDS.includes(provider)) {
      return aiProviderError(res, 'provider', 'Choose a supported AI provider.');
    }
    const meta = providerMeta(provider);
    const baseUrl = (typeof body.baseUrl === 'string' && body.baseUrl.trim())
      ? body.baseUrl.trim()
      : (saved && saved.provider === provider ? (saved.baseUrl || '') : '');
    const effectiveBase = (baseUrl || meta.defaultBaseUrl || '').replace(/\/+$/, '');
    if (meta.requiresBaseUrl && !baseUrl) {
      return aiProviderError(res, 'baseUrl', 'A custom provider needs its base URL.');
    }
    if (!effectiveBase || !allowedProviderBaseUrl(effectiveBase)) {
      return aiProviderError(res, 'baseUrl', 'Use an https URL (http is only allowed for localhost).');
    }
    const typedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : '';
    const savedKey = saved && saved.provider === provider ? decryptSecret(saved.apiKeyEnc) : '';
    const apiKey = typedKey || savedKey;
    if (!apiKey) {
      return aiProviderError(res, 'apiKey', `Enter an API key for ${meta.label} before testing.`);
    }
    const model = (typeof body.model === 'string' && body.model.trim())
      ? body.model.trim()
      : (saved && saved.provider === provider ? saved.model : '') || meta.defaultModel;

    const result = await testProvider({
      source: 'school',
      provider,
      kind: meta.kind,
      label: meta.label,
      baseUrl: effectiveBase,
      apiKey,
      model
    });

    // Persist the receipt only when the saved configuration was tested, not a
    // key the director typed but has not saved yet.
    if (saved && saved.provider === provider && !typedKey) {
      saved.lastTestedAt = new Date();
      saved.lastTestStatus = result.ok ? 'ok' : 'failed';
      saved.lastTestMessage = String(result.message || '').slice(0, 500);
      await saved.save();
      invalidateSchoolSetting(schoolId);
    }

    res.json({
      ok: !!result.ok,
      message: result.message,
      latencyMs: result.latencyMs,
      provider: result.provider,
      model: result.model,
      sample: result.sample
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/settings/ai', requireDirector, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    await SchoolAISetting.deleteOne({ schoolId });
    invalidateSchoolSetting(schoolId);
    res.json({ ok: true, settings: publicAISettings(null), savedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/settings/overview', requireAdmin, academicLeadershipView, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [school, rules, subjectCount, lastChange] = await Promise.all([
      School.findById(schoolId).select('name code logo settingsUpdatedAt').lean(),
      PassRule.find({ schoolId }).sort({ grade: 1 }).lean(),
      Subject.countDocuments({ schoolId }),
      AuditLog.findOne({ schoolId, targetType: 'settings' })
        .sort({ createdAt: -1 })
        .select('createdAt details actorType')
        .lean()
    ]);
    res.json({
      school: school ? {
        name: school.name,
        code: school.code || '',
        logo: school.logo || '',
        settingsUpdatedAt: school.settingsUpdatedAt || null
      } : null,
      rules: rules.map((rule) => ({
        grade: rule.grade,
        passMark: rule.passMark,
        updatedAt: rule.updatedAt || null
      })),
      defaults: DEFAULT_PASS_RULES,
      stats: { subjects: subjectCount, configuredGrades: rules.length },
      lastSaved: {
        at: (lastChange && lastChange.createdAt) || (school && school.settingsUpdatedAt) || null,
        section: (lastChange && lastChange.details && lastChange.details.section) || '',
        actorType: (lastChange && lastChange.actorType) || ''
      }
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/settings/pass-rules', requireAdmin, academicLeadershipView, async (req, res) => {
  try {
    const rules = await PassRule.find({ schoolId: req.session.school_id }).sort({ grade: 1 });
    res.json({ rules, defaults: DEFAULT_PASS_RULES });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/settings/pass-rules', requireAdmin, academicLeadershipOnly, async (req, res) => {
  const { rules } = req.body || {};
  try {
    if (!Array.isArray(rules) || rules.length === 0) {
      return res.status(400).json({ error: 'Provide at least one grade pass rule.', field: 'rules' });
    }
    if (rules.length > 12) {
      return res.status(400).json({ error: 'A school has at most 12 grade pass rules.', field: 'rules' });
    }

    const seen = new Set();
    const clean = [];
    for (const rule of rules) {
      const grade = Number(rule && rule.grade);
      const passMark = Number(rule && rule.passMark);
      if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
        return res.status(400).json({ error: 'Every pass rule needs a grade between 1 and 12.', field: 'grade' });
      }
      if (!Number.isFinite(passMark) || passMark < 0 || passMark > 100) {
        return res.status(400).json({ error: `Grade ${grade} needs a pass mark between 0 and 100.`, field: 'passMark' });
      }
      if (seen.has(grade)) {
        return res.status(400).json({ error: `Grade ${grade} was submitted more than once.`, field: 'grade' });
      }
      seen.add(grade);
      // Percentages are stored to two decimal places; the UI sends whole marks.
      clean.push({ grade, passMark: Math.round(passMark * 100) / 100 });
    }

    const schoolId = req.session.school_id;
    await PassRule.bulkWrite(clean.map((rule) => ({
      updateOne: {
        filter: { schoolId, grade: rule.grade },
        update: { $set: { passMark: rule.passMark } },
        upsert: true
      }
    })));

    const saved = await PassRule.find({ schoolId }).sort({ grade: 1 }).lean();
    const savedAt = await recordSettingsChange(req, 'Academic rules', {
      part: 'pass-rules',
      grades: clean.map((rule) => rule.grade)
    });
    res.json({
      ok: true,
      savedAt,
      rules: saved.map((rule) => ({
        grade: rule.grade,
        passMark: rule.passMark,
        updatedAt: rule.updatedAt || null
      }))
    });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'Another request changed these pass rules. Reload and try again.' });
    }
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The Settings screen edits the whole EES selection at once. This deliberately
// writes the existing Subject.isEes field rather than introducing a second
// pass/fail configuration: the marks engine, report cards and analytics already
// read that field.
router.put('/settings/pass-fail-subjects', requireAdmin, academicLeadershipOnly, async (req, res) => {
  const { selectedIds } = req.body || {};
  try {
    if (!Array.isArray(selectedIds)) {
      return res.status(400).json({ error: 'selectedIds must be an array of subject identifiers.', field: 'selectedIds' });
    }
    if (selectedIds.length > 2000) {
      return res.status(400).json({ error: 'Too many subjects selected at once.', field: 'selectedIds' });
    }
    const ids = [...new Set(selectedIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (ids.some((id) => !mongoose.isValidObjectId(id))) {
      return res.status(400).json({ error: 'One or more subject identifiers are invalid.', field: 'selectedIds' });
    }

    const schoolId = req.session.school_id;
    if (ids.length) {
      const found = await Subject.countDocuments({ schoolId, _id: { $in: ids } });
      if (found !== ids.length) {
        return res.status(400).json({ error: 'One or more selected subjects no longer exist in this school.', field: 'selectedIds' });
      }
    }

    const objectIds = ids.map((id) => new mongoose.Types.ObjectId(id));
    // A single pipeline update sets the flag on every subject for this school in
    // one statement, so there is no window in which the old and new selections
    // are both partly applied.
    const result = await Subject.updateMany(
      { schoolId },
      [{ $set: { isEes: { $in: ['$_id', objectIds] } } }],
      { updatePipeline: true }
    );
    const saved = await Subject.find({ schoolId, isEes: true }).select('_id').lean();
    const savedAt = await recordSettingsChange(req, 'Academic rules', {
      part: 'pass-fail-subjects',
      selected: saved.length,
      changed: result.modifiedCount
    });
    res.json({
      ok: true,
      savedAt,
      selectedIds: saved.map((subject) => String(subject._id)),
      updated: result.modifiedCount
    });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- School logo ----------
// Director-owned branding. The file lands under uploads/branding, which
// index.js does not mark as a private upload directory, so /uploads/branding/…
// is served publicly and every workspace shell can render it straight from the
// session without an extra authenticated fetch.
const logoUpload = makeUploader('branding', ['.jpg', '.jpeg', '.png', '.webp'], PHOTO_MB).upload.single('logo');

function removeLogoFile(oldLogo) {
  if (!oldLogo || !oldLogo.startsWith('/uploads/branding/')) return;
  try {
    const fs = require('fs');
    const path = require('path');
    fs.unlinkSync(path.resolve(__dirname, '..', '..', 'uploads', oldLogo.slice('/uploads/'.length)));
  } catch { /* file already gone */ }
}

// Multer only sees the filename and the browser-supplied MIME type. A renamed
// executable can pass an extension whitelist, so the first bytes decide whether
// this really is a JPEG, PNG or WebP. Returns the detected kind or ''.
function detectImageKind(filePath) {
  const fs = require('fs');
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(12);
    fs.readSync(fd, head, 0, 12, 0);
    if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpg';
    if (head.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
    if (head.subarray(0, 4).toString('ascii') === 'RIFF'
      && head.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
    return '';
  } catch {
    return '';
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* already closed */ }
    }
  }
}

function extensionMatchesKind(originalName, kind) {
  const path = require('path');
  const ext = path.extname(originalName || '').toLowerCase();
  if (kind === 'jpg') return ext === '.jpg' || ext === '.jpeg';
  if (kind === 'png') return ext === '.png';
  if (kind === 'webp') return ext === '.webp';
  return false;
}

function discardUploadedFile(file) {
  if (!file || !file.path) return;
  try { require('fs').unlinkSync(file.path); } catch { /* already gone */ }
}

router.put('/school-logo', requireAdmin, ensureDirectorsOnly, logoUpload, async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Choose a JPG, PNG or WebP image to upload.' });
    const kind = detectImageKind(req.file.path);
    if (!kind || !extensionMatchesKind(req.file.originalname, kind)) {
      discardUploadedFile(req.file);
      return res.status(400).json({ error: 'The file is not a valid JPG, PNG or WebP image.' });
    }
    const school = await School.findById(req.session.school_id);
    if (!school) {
      discardUploadedFile(req.file);
      return res.status(404).json({ error: 'School not found.' });
    }
    const old = school.logo;
    school.logo = '/uploads/branding/' + req.file.filename;
    try {
      await school.save();
    } catch (err) {
      discardUploadedFile(req.file);
      throw err;
    }
    removeLogoFile(old);
    const savedAt = await recordSettingsChange(req, 'School identity', { part: 'logo' });
    res.json({ logo: school.logo, savedAt });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/school-logo', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const school = await School.findById(req.session.school_id);
    if (!school) return res.status(404).json({ error: 'School not found.' });
    const old = school.logo;
    school.logo = '';
    await school.save();
    removeLogoFile(old);
    const savedAt = await recordSettingsChange(req, 'School identity', { part: 'logo-remove' });
    res.json({ logo: '', savedAt });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Export ----------
// Both exports are written so the file imports straight back through the import
// endpoints above: every cell is quoted (names may hold commas), a BOM marks the
// file as UTF-8 for Excel, and the marks sheet carries a Source column so an
// exam-calculated score is never frozen into a manual mark on re-import.

function csvSheet(header, rows) {
  const lines = [header, ...rows].map((r) => r.map(csvCell).join(','));
  // UTF-8 BOM, written as a char code so this file stays plain ASCII.
  return String.fromCharCode(0xfeff) + lines.join('\r\n');
}

router.get('/export/students', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  const students = await Student.find({ schoolId: req.session.school_id });
  const rows = students.map((s) => [
    s.studentId, s.firstName, s.lastName, s.grade, s.section,
    s.stream || '', s.academicYear || '',
    // Student carries no createdAt column; the ObjectId's timestamp is the
    // record's creation time. (The old code called s.createdAt.toISOString(),
    // which threw for every student and made this endpoint return 500.)
    s.createdAt ? s.createdAt.toISOString() : s._id.getTimestamp().toISOString()
  ]);
  await logAudit({
    schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
    action: 'data_export', targetType: 'export', targetId: 'students',
    details: { dataset: 'students', format: 'csv', records: rows.length, mode: 'quick' }
  });
  res.header('Content-Type', 'text/csv; charset=utf-8');
  res.attachment('students.csv');
  res.send(csvSheet(['Student ID', 'First', 'Last', 'Grade', 'Section', 'Stream', 'Acad Year', 'Registered At'], rows));
});

router.get('/export/marks', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  const marks = await Mark.find({ schoolId: req.session.school_id }).populate('subjectId');
  const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: marks.map(m => m.studentId) } });
  const sMap = {};
  students.forEach(s => sMap[s.studentId] = s);
  const rows = marks.map((m) => {
    const s = sMap[m.studentId];
    const name = s ? `${s.firstName} ${s.lastName}` : '';
    return [
      m.studentId, name, s ? s.grade : '', s ? s.section : '',
      m.subjectId ? m.subjectId.name : '', m.score, m.semester, m.academicYear,
      m.scoreSource || ''
    ];
  });
  await logAudit({
    schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
    action: 'data_export', targetType: 'export', targetId: 'marks',
    details: { dataset: 'marks', format: 'csv', records: rows.length, mode: 'quick' }
  });
  res.header('Content-Type', 'text/csv; charset=utf-8');
  res.attachment('marks.csv');
  res.send(csvSheet(['Student ID', 'Name', 'Grade', 'Section', 'Subject', 'Score', 'Semester', 'Acad Year', 'Source'], rows));
});

// ---------- Export centre (advanced) ----------
// The catalogue, preview, generation and history endpoints behind the School
// Data Export Center. Every dataset definition, field allowlist, school scope
// and redaction rule lives in services/exportCenter.js -- these routes only
// authenticate, validate and stream.
const EXPORT_FORMAT_KEYS = new global.Set(exportCenter.FORMATS.map((f) => f.key));
const EXPORT_HISTORY_ACTIONS = ['data_export', 'data_export_failed'];
const EXPORT_HISTORY_LIMITS = new global.Set([10, 25, 50]);
// Honest ceiling: rows are assembled in memory, so a runaway export is refused
// with guidance instead of exhausting the server.
const MAX_EXPORT_ROWS = 250000;

function exportError(message, code, status = 400) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function parseExportRequest(req) {
  const body = req.body || {};
  const dataset = String(body.dataset || '').trim();
  if (!dataset) throw exportError('Select an export type.', 'unknown_dataset');
  const format = String(body.format || 'csv').trim().toLowerCase();
  if (!EXPORT_FORMAT_KEYS.has(format)) throw exportError('Choose a supported export format.', 'unsupported_format');
  const fields = Array.isArray(body.fields) ? body.fields.map(String).slice(0, 200) : null;
  const filters = (body.filters && typeof body.filters === 'object' && !Array.isArray(body.filters)) ? body.filters : {};
  return { dataset, format, fields, filters };
}

function exportAuditScope(prepared) {
  const f = prepared.filters;
  return {
    academicYear: f.academicYear,
    grades: f.grades.length,
    sections: f.sections.length,
    subjects: f.subjects.length,
    exams: f.exams.length,
    filtered: exportCenter.hasActiveFilters(f),
    fields: prepared.fields.length
  };
}

router.get('/export/catalog', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const [catalog, options] = await Promise.all([
      exportCenter.catalogue(),
      exportCenter.options(req.session.school_id)
    ]);
    res.json({ ...catalog, options, generatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/export/preview', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const { dataset, format, fields, filters } = parseExportRequest(req);
    const preview = await exportCenter.previewExport({ schoolId: req.session.school_id, datasetKey: dataset, fields, filters });
    if (!preview.dataset.formats.includes(format)) {
      return res.status(400).json({
        error: `${preview.dataset.label} does not support the ${format.toUpperCase()} format.`,
        code: 'unsupported_format'
      });
    }
    res.json({ ...preview, format });
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/export/generate', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  let dataset = '';
  let format = '';
  try {
    const parsed = parseExportRequest(req);
    dataset = parsed.dataset;
    format = parsed.format;
    const schoolId = req.session.school_id;

    const prepared = await exportCenter.prepareExport({ schoolId, datasetKey: dataset, fields: parsed.fields, filters: parsed.filters });
    if (!prepared.dataset.formats.includes(format)) {
      throw exportError(`${prepared.dataset.label} does not support the ${format.toUpperCase()} format.`, 'unsupported_format');
    }

    const count = await exportCenter.countRows(prepared.dataset, prepared.ctx, prepared.filter);
    if (count === 0) {
      throw exportError('No records match the selected filters. Adjust the filters and try again.', 'no_records');
    }
    if (format === 'xlsx' && count > exportCenter.MAX_XLSX_ROWS) {
      throw exportError(`An Excel workbook is limited to ${exportCenter.MAX_XLSX_ROWS.toLocaleString()} rows. Choose CSV for this export.`, 'too_large', 413);
    }
    if (count > MAX_EXPORT_ROWS) {
      throw exportError(`This export has ${count.toLocaleString()} rows, above the ${MAX_EXPORT_ROWS.toLocaleString()}-row limit. Narrow the filter and try again.`, 'too_large', 413);
    }

    const filename = exportCenter.filenameFor(prepared.dataset, prepared.fields, prepared.filters, prepared.ctx, format);
    await logAudit({
      schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'data_export', targetType: 'export', targetId: prepared.dataset.key,
      details: {
        dataset: prepared.dataset.key, format, records: count,
        filename, scope: exportAuditScope(prepared)
      }
    });

    const rows = await exportCenter.loadRows(prepared.dataset, prepared.ctx, prepared.filter);
    const projected = exportCenter.project(rows, prepared.fields);

    if (format === 'csv') {
      res.attachment(filename);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.write(exportCenter.buildCsvStreamHeader(prepared.fields));
      for (const row of projected) res.write(exportCenter.csvRow(row));
      res.end();
      return;
    }
    if (format === 'json') {
      res.attachment(filename);
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.send(exportCenter.buildJson(prepared.fields, projected));
      return;
    }
    const buffer = buildXlsx({
      sheetName: prepared.dataset.label,
      columns: prepared.fields.map((f) => ({ label: f.header })),
      rows: projected
    });
    res.attachment(filename);
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.send(buffer);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message, code: err.code });
    console.error('[admin.js]', req.method, req.originalUrl, err);
    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'data_export_failed', targetType: 'export', targetId: dataset,
      details: { dataset, format, reason: 'server_error' }
    });
    res.status(500).json({ error: 'The export could not be generated. Please try again.' });
  }
});

router.get('/export/history', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = EXPORT_HISTORY_LIMITS.has(requestedLimit) ? requestedLimit : 10;

    const filter = { schoolId, action: { $in: EXPORT_HISTORY_ACTIONS } };
    const total = await AuditLog.countDocuments(filter);
    const pages = Math.max(1, Math.ceil(total / limit));
    const page = Math.min(requestedPage, pages);

    const entries = await AuditLog.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean();

    const staffIds = [...new global.Set(entries
      .filter((e) => STAFF_ACTOR_TYPES.has(String(e.actorType)) && mongoose.Types.ObjectId.isValid(String(e.actorId)))
      .map((e) => String(e.actorId)))];
    const staff = staffIds.length
      ? await Admin.find({ _id: { $in: staffIds }, schoolId }).select('fullName role').lean()
      : [];
    const staffById = Object.fromEntries(staff.map((s) => [String(s._id), s]));

    const records = entries.map((entry) => {
      const details = entry.details || {};
      const datasetKey = String(details.dataset || entry.targetId || '');
      const dataset = exportCenter.DATASET_BY_KEY.get(datasetKey);
      const person = staffById[String(entry.actorId)];
      return {
        id: String(entry._id),
        dataset: datasetKey,
        datasetLabel: dataset ? dataset.label : (datasetKey ? humanizeAction(datasetKey) : 'Unknown export'),
        format: String(details.format || '').toUpperCase(),
        records: Number(details.records) || 0,
        filename: String(details.filename || ''),
        mode: String(details.mode || 'configured'),
        status: entry.action === 'data_export_failed' ? 'Failed' : 'Completed',
        actor: person ? (person.fullName || 'Unnamed staff member') : 'Former staff account',
        actorRole: person ? (ROLE_LABELS[person.role] || person.role || '') : '',
        createdAt: entry.createdAt
      };
    });

    res.json({ entries: records, total, page, limit, pages, generatedAt: new Date().toISOString() });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Platform announcements (read + reply) ----------
// The owner broadcast API lives in superadmin.js. Directors read the published
// notices that apply to their school here and answer on the same thread.
router.get('/platform-announcements', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const announcements = await PlatformAnnouncement.find(platformNoticeQuery(req.session))
      .sort({ pinned: -1, publishedAt: -1, createdAt: -1 })
      .limit(100)
      .lean();
    const adminId = String(req.session.admin_id);
    announcements.forEach((a) => { a.isRead = (a.readBy || []).includes(adminId); delete a.readBy; });
    res.json({ announcements });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/platform-announcements/:id/reply', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  const body = String(req.body?.body || '').trim();
  if (!body) return res.status(400).json({ error: 'Reply required.' });
  if (body.length > 4000) return res.status(400).json({ error: 'Reply is too long (max 4000 characters).' });
  try {
    const announcement = await PlatformAnnouncement.findOne({
      _id: req.params.id,
      ...platformNoticeQuery(req.session)
    });
    if (!announcement) return res.status(404).json({ error: 'Not found' });
    const school = await School.findById(req.session.school_id).select('name').lean();
    announcement.replies.push({
      authorId: String(req.session.admin_id),
      authorName: req.session.full_name || req.session.username || 'Director',
      authorRole: req.session.liveRole || req.session.role || 'director',
      schoolId: req.session.school_id || null,
      schoolName: school ? school.name : '',
      body
    });
    announcement.updatedAt = new Date();
    await announcement.save();
    const reply = announcement.replies[announcement.replies.length - 1];
    res.json({ reply, replies: announcement.replies });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Ads ----------
// Published ads are durable Notification rows, so they stay in the director's
// history until the author removes them. Legacy rows created before `createdBy`
// existed are still listed so they can be cleaned up, but they are never fed
// back into a director's own notification inbox.
router.get('/ads', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    const owner = String(req.session.admin_id);
    const ads = await Notification.find({
      schoolId: req.session.school_id,
      type: 'ad',
      $or: [{ createdBy: owner }, { createdBy: { $in: ['', null] } }]
    }).sort({ createdAt: -1 }).limit(200).lean();
    res.json({ ads });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/ads/:id', requireAdmin, ensureDirectorsOnly, async (req, res) => {
  try {
    if (!mongoose.Types.ObjectId.isValid(req.params.id)) return res.status(404).json({ error: 'Not found' });
    const ad = await Notification.findOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      type: 'ad'
    });
    if (!ad) return res.status(404).json({ error: 'Not found' });
    if (ad.createdBy && String(ad.createdBy) !== String(req.session.admin_id)) {
      return res.status(403).json({ error: 'Only the creator can delete this announcement.' });
    }
    await Notification.deleteOne({ _id: ad._id, schoolId: req.session.school_id, type: 'ad' });
    removeLearningFile(ad.filePath);
    res.json({ ok: true, id: String(ad._id) });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/ads', requireAdmin, ensureDirectorsOnly, uploadFields, async (req, res) => {
  const { school_id } = req.session;
  const creatorId = String(req.session.admin_id);
  const { title, content, targets, target } = req.body || {};
  try {
    const file = req.files && req.files.file && req.files.file[0];
    let audiences = [];
    if (Array.isArray(targets)) audiences = targets.filter(Boolean);
    else if (typeof targets === 'string' && targets.trim()) {
      try { const arr = JSON.parse(targets); if (Array.isArray(arr)) audiences = arr.filter(Boolean); } catch  { audiences = [targets]; }
    }
    // Legacy single-student target (id).
    let recipientId = '';
    if (!audiences.length && target) recipientId = target;
    if (!audiences.length && !target) audiences.push('all_students');
    const needsTeachers = audiences.some(a => /teacher|admin/.test(a));
    const notif = await Notification.create({
      schoolId: school_id,
      type: 'ad',
      title: title || '',
      content: content || '',
      audiences,
      recipientId,
      recipientType: (needsTeachers || recipientId) ? 'all' : 'student',
      createdBy: creatorId,
      filePath: file ? '/uploads/learning/' + file.filename : '',
      fileName: file ? file.originalname : ''
    });
    const { notifyStudents, notifyAdmins } = require('../ws');
    if (needsTeachers) {
      // The ad row itself is the in-app delivery. Email uses the same audience
      // but must not create a second, duplicate notification row for anyone.
      notifyAdmins(school_id, { type: 'notification', notification: notif }, null, creatorId);
      notifyRoles({
        schoolId: school_id, roles: ['academics', 'homeroom_teacher', 'subject_teacher', 'admin', 'director', 'registrar'],
        category: 'general', type: 'ad', title: title || 'School announcement', content: content || '',
        inApp: false, excludeUserIds: [creatorId]
      }).catch(err => console.error('[admin.js] ad role email failed:', err.message));
    } else {
      notifyStudents(school_id, { type: 'notification', notification: notif }, null);
      notifyStudentAccounts({
        schoolId: school_id, category: 'general', type: 'ad',
        title: title || 'School announcement', content: content || '',
        inApp: false
      }).catch(err => console.error('[admin.js] ad student email failed:', err.message));
    }
    res.json({ notification: notif });
  } catch (err) {
    console.error('[admin.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Learning (academics & teachers) ----------
// The academic coordinator and teachers share resources here — published
// immediately, no approval needed — and moderate student-pending submissions.
// Access is enforced by learningStaffOnly; students browse through the separate
// student-facing routes in learning.js.
const LEARNING_CATS = ['#books', '#videos', '#audios', '#documents', '#others'];

function learningTypeFromExt(fileName) {
  const ext = require('path').extname(fileName || '').toLowerCase().replace('.', '');
  if (['pdf'].includes(ext)) return 'book';
  if (['mp4', 'avi', 'mov', 'mkv', 'webm'].includes(ext)) return 'video';
  if (['mp3', 'aac', 'wav', 'ogg', 'flac'].includes(ext)) return 'audio';
  if (['doc', 'docx', 'txt', 'ppt', 'pptx', 'xls', 'xlsx'].includes(ext)) return 'document';
  return 'other';
}

// Best-effort disk cleanup, shared by delete and by an edit that replaces the
// file. Never throws: a missing file must not fail the API call.
function removeLearningFile(filePath, thumbPath) {
  const fs = require('fs');
  const path = require('path');
  try {
    if (filePath) {
      const f = filePath.replace('/uploads/learning/', '');
      fs.unlinkSync(path.resolve(__dirname, '..', '..', 'uploads', 'learning', f));
    }
  } catch  { /* already gone */ }
  try {
    if (thumbPath) {
      const t = thumbPath.replace('/uploads/learning/thumbs/', '');
      fs.unlinkSync(path.resolve(__dirname, '..', '..', 'uploads', 'learning', 'thumbs', t));
    }
  } catch  { /* already gone */ }
}

// List resources for the school (any status). Accepts the same subject / grade /
// keyword filters as the student library via ?subjectId=&gradeLevel=&q=.
router.get('/learning/all', requireAdmin, learningStaffOnly, async (req, res) => {
  const resources = await LearningResource.find(resourceQuery(req.session.school_id, req.query)).sort({ createdAt: -1 });
  res.json({ resources });
});

router.post('/learning', requireAdmin, learningStaffOnly, uploadFields, async (req, res) => {
  const { school_id } = req.session;
  const { title, description, source, subjectId, gradeLevel } = req.body;
  try {
    if (!title) return res.status(400).json({ error: 'Title required.' });
    const file = req.files && (req.files.file && req.files.file[0]);
    const thumb = req.files && (req.files.thumbnail && req.files.thumbnail[0]);
    if (!file) return res.status(400).json({ error: 'Please choose a file to share.' });

    const filePath = '/uploads/learning/' + file.filename;
    const thumbnailPath = thumb ? '/uploads/learning/thumbs/' + thumb.filename : '';
    const ft = learningTypeFromExt(file.originalname) || 'other';
    const cat = LEARNING_CATS.find(c => c.replace('#', '') === ft) || '#documents';
    const admin = await Admin.findById(req.session.admin_id);
    // Resolve the subject within this school so a crafted id cannot attach
    // another school's subject label to a resource.
    const subject = subjectId ? await Subject.findOne({ _id: subjectId, schoolId: school_id }) : null;
    const resource = await LearningResource.create({
      schoolId: school_id,
      title,
      description: description || '',
      source: source || '',
      fileName: file.originalname,
      filePath,
      fileType: ft,
      thumbnailPath,
      category: cat,
      subjectId: subject ? subject._id : null,
      subjectName: subject ? subject.name : '',
      gradeLevel: gradeLevel ? Number(gradeLevel) : null,
      uploadedByType: 'admin',
      uploadedById: String(req.session.admin_id),
      uploaderName: admin ? admin.fullName : req.session.full_name || 'Staff',
      status: 'approved'
    });
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'resource_share', targetType: 'resource', targetId: String(resource._id) });
    // Alert the students: in-app for everyone, plus email for those who kept it
    // on. Per-student rows (rather than one broadcast) so each account's
    // preferences are honoured.
    try {
      const students = await Student.find({ schoolId: school_id, email: { $ne: '' } }).select('studentId email');
      await notifyMany({
        schoolId: school_id,
        userType: 'student',
        category: 'resources',
        type: 'media',
        title: 'New learning resource',
        content: `${resource.uploaderName} shared "${resource.title}".`,
        link: '/student/learning',
        recipients: students.map(s => ({ userId: s.studentId, email: s.email }))
      });
    } catch (err) {
      console.error('[admin.js] resource notify failed:', err.message);
    }
    res.json({ resource });
  } catch (err) {
    console.error('[admin.js] learning upload error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Edit a resource in place. Every field is optional; an uploaded replacement
// file/thumbnail swaps the stored bytes. The old file is removed only after the
// new path is saved, so a failed write cannot leave a dangling reference.
router.put('/learning/:id', requireAdmin, learningStaffOnly, uploadFields, async (req, res) => {
  const { school_id } = req.session;
  const { title, description, source, subjectId, gradeLevel } = req.body;
  try {
    const resource = await LearningResource.findOne({ _id: req.params.id, schoolId: school_id });
    if (!resource) return res.status(404).json({ error: 'Not found' });

    if (title !== undefined) resource.title = title;
    if (description !== undefined) resource.description = description;
    if (source !== undefined) resource.source = source;
    if (subjectId !== undefined) {
      const subject = subjectId ? await Subject.findOne({ _id: subjectId, schoolId: school_id }) : null;
      resource.subjectId = subject ? subject._id : null;
      resource.subjectName = subject ? subject.name : '';
    }
    if (gradeLevel !== undefined) resource.gradeLevel = gradeLevel ? Number(gradeLevel) : null;

    const file = req.files && (req.files.file && req.files.file[0]);
    const thumb = req.files && (req.files.thumbnail && req.files.thumbnail[0]);
    if (file) {
      const oldFile = resource.filePath;
      resource.filePath = '/uploads/learning/' + file.filename;
      resource.fileName = file.originalname;
      const ft = learningTypeFromExt(file.originalname) || 'other';
      resource.fileType = ft;
      resource.category = LEARNING_CATS.find(c => c.replace('#', '') === ft) || '#documents';
      removeLearningFile(oldFile, null);
    }
    if (thumb) {
      const oldThumb = resource.thumbnailPath;
      resource.thumbnailPath = '/uploads/learning/thumbs/' + thumb.filename;
      removeLearningFile(null, oldThumb);
    }

    await resource.save();
    await logAudit({ schoolId: school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'resource_edit', targetType: 'resource', targetId: String(resource._id) });
    res.json({ resource });
  } catch (err) {
    console.error('[admin.js] learning edit error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/learning/pending', requireAdmin, learningStaffOnly, async (req, res) => {
  const resources = await LearningResource.find({ schoolId: req.session.school_id, status: 'pending' }).sort({ createdAt: -1 });
  res.json({ resources });
});

// A student's submission has just been decided; tell them over the channels
// their preferences allow. Failures are logged, never allowed to fail the
// decision itself.
async function notifyResourceDecision(schoolId, resource, approved) {
  if (!resource || resource.uploadedByType !== 'student' || !resource.uploadedById) return;
  try {
    const student = await Student.findOne({ schoolId, studentId: resource.uploadedById }).select('email');
    await notifyUser({
      schoolId,
      userType: 'student',
      userId: resource.uploadedById,
      email: student ? student.email : '',
      category: 'resources',
      type: 'media',
      title: approved ? 'Learning resource approved' : 'Learning resource not approved',
      content: approved
        ? `Your resource "${resource.title}" was approved and is now visible to students.`
        : `Your resource "${resource.title}" was reviewed and was not approved.`,
      link: '/student/learning'
    });
  } catch (err) {
    console.error('[admin.js] resource decision notify failed:', err.message);
  }
}

router.post('/learning/:id/approve', requireAdmin, learningStaffOnly, async (req, res) => {
  const r = await LearningResource.findOneAndUpdate({ _id: req.params.id, schoolId: req.session.school_id }, { status: 'approved' }, { returnDocument: 'after' });
  await notifyResourceDecision(req.session.school_id, r, true);
  res.json({ resource: r });
});

router.post('/learning/:id/reject', requireAdmin, learningStaffOnly, async (req, res) => {
  const r = await LearningResource.findOneAndUpdate({ _id: req.params.id, schoolId: req.session.school_id }, { status: 'rejected' }, { returnDocument: 'after' });
  await notifyResourceDecision(req.session.school_id, r, false);
  res.json({ resource: r });
});

router.delete('/learning/:id', requireAdmin, learningStaffOnly, async (req, res) => {
  const r = await LearningResource.findOne({ _id: req.params.id, schoolId: req.session.school_id });
  if (!r) return res.status(404).json({ error: 'Not found' });
  await LearningResource.deleteOne({ _id: r._id });
  try {
    const { ResourceReaction, ResourceComment } = require('../models');
    await ResourceReaction.deleteMany({ resourceId: r._id });
    await ResourceComment.deleteMany({ resourceId: r._id });
  } catch  {}
  removeLearningFile(r.filePath, r.thumbnailPath);
  res.json({ ok: true });
});

// Surfaces multer rejections (oversized enrollment scans and the like) as a 413
  // with the real cap. These happen before the route handler, so the per-route
  // try/catch never sees them and they would otherwise become a 500.
router.use((err, req, res, next) => {
  // The cap depends on which upload failed: logos are images (PHOTO_MB),
  // everything else in this router is paperwork (DOC_MB).
  const capMb = (req.originalUrl || '').includes('school-logo') ? PHOTO_MB : DOC_MB;
  const uploadError = describeUploadError(err, capMb);
  if (!uploadError) return next(err);
  res.status(413).json({ error: uploadError });
});

module.exports = router;
module.exports.cascadeStudentId = cascadeStudentId;
