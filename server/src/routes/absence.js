const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const {
  AbsenceRequest, Student, TeacherAssignment, Admin, AttendanceNotice, Attendance, Parent
} = require('../models');
const {
  requireStudent, requireParent, requireAdmin, requireStudentOrParent, requireAcademic,
  requirePermission, getToken, verifyToken, isDirector, isHomeroomTeacher
} = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const { notifyUser } = require('../services/notify');
const { staffAbsencePath } = require('../utils/staffWorkspace');
const {
  REASON_CATEGORIES,
  reasonCategoryMeta,
  requestTypeOf,
  applyApprovedLeave,
  applyApprovedExplanation,
  revokeAttendance
} = require('../services/absenceAttendance');

const { notifyStudents, notifyParents, notifyAdmins, notifyAdminRoles } = require('../ws');
const { PHOTO_MB, describeUploadError } = require('../utils/uploadLimits');
const { makeUploader } = require('../utils/upload');

// Absence evidence may be a scan/photo or a PDF. The extension whitelist is not
// enough on its own: the browser supplies the mimetype and extension, so a
// renamed executable would pass. The magic-byte check below is what decides.
const ABSENCE_DOC_EXTS = ['.pdf', '.jpg', '.jpeg', '.png'];
const { upload: absenceUpload } = makeUploader('absence', ABSENCE_DOC_EXTS, PHOTO_MB);
const absenceUploadFields = absenceUpload.fields([
  { name: 'document', maxCount: 1 },
  // Existing clients still send the old field name. Accept it so a cached form
  // does not lose a document after this release.
  { name: 'sickCard', maxCount: 1 }
]);

const DOCUMENT_SIGNATURES = {
  '.jpg': [0xFF, 0xD8, 0xFF],
  '.jpeg': [0xFF, 0xD8, 0xFF],
  '.png': [0x89, 0x50, 0x4E, 0x47],
  '.pdf': [0x25, 0x50, 0x44, 0x46] // %PDF
};

// Multer stores two possible fields. Normalise them to req.file so the rest of
// the workflow (and the existing file cleanup) has one shape to reason about.
function normalizeAbsenceUpload(req, res, next) {
  const files = req.files || {};
  req.file = (files.document && files.document[0]) || (files.sickCard && files.sickCard[0]) || null;
  next();
}

// Runs after multer. A file whose bytes do not match a permitted document header
// is deleted and refused rather than stored and served.
function verifyAbsenceDocument(req, res, next) {
  if (!req.file) return next();
  const ext = path.extname(req.file.originalname || '').toLowerCase();
  const sig = DOCUMENT_SIGNATURES[ext];
  try {
    const head = fs.readFileSync(req.file.path);
    const valid = Boolean(sig && sig.every((b, i) => head[i] === b));
    if (!valid) {
      removeUploadedFile(req);
      return res.status(400).json({ error: 'That file is not a valid PDF, JPG or PNG document.' });
    }
  } catch {
    removeUploadedFile(req);
    return res.status(400).json({ error: 'That file could not be read. Choose the document again.' });
  }
  next();
}

function toDateStr(d) {
  return new Date(d).toISOString().slice(0, 10);
}

// An absence/leave request can never span more than a school year. Cap it so a
// crafted from/to pair (1900 -> 9999) cannot make dayRange() spin through
// millions of iterations.
const MAX_ABSENCE_DAYS = 366;
const MAX_REASON_LENGTH = 2000;
const ABSENCE_EXPLANATION = 'absence_explanation';
const LEAVE_PERMISSION = 'leave_permission';
const STAFF_LEAVE = 'staff_leave';
const STUDENT_REQUEST_TYPES = [ABSENCE_EXPLANATION, LEAVE_PERMISSION];
// Legacy values stay accepted for cached clients and old tests. New clients send
// `requestType`; `type` is still persisted for rows and screens that predate it.
const LEGACY_REQUEST_TYPES = ['reason', 'sick_card', 'leave'];
const REASON_CATEGORY_VALUES = REASON_CATEGORIES.map((category) => category.value);

// The pending-row lookup below stops a repeat submission, but two requests
// arriving at the same instant could both finish that lookup before either
// creates its row. This short-lived guard closes that in-process race while the
// request is being stored. It is released in a finally block, including when a
// duplicate is refused or the database write fails.
const submissionLocks = new Set();

// Date-only values are parsed in UTC. `new Date('2026-10-21')` is already UTC,
// but `new Date('2026-10-21T23:00')` is not, and the old code accepted both.
// That let a timezone suffix move the stored day. Accept only the exact
// YYYY-MM-DD shape the form and database use, and reject impossible dates such
// as 2026-02-31 instead of letting JavaScript roll them into March.
function parseDateOnly(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [year, month, day] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return date;
}

function parseDates(fromDate, toDate) {
  const from = parseDateOnly(fromDate);
  if (!from) return null;
  // A single-day request may omit the end date.
  const to = toDate == null || toDate === '' ? from : parseDateOnly(toDate);
  if (!to) return null;
  if (to < from) return null;
  const days = Math.floor((to - from) / 86400000) + 1;
  if (days > MAX_ABSENCE_DAYS) return null;
  return { from: toDateStr(from), to: toDateStr(to), days };
}

function dayRange(from, to) {
  const out = [];
  const d = parseDateOnly(from);
  const end = parseDateOnly(to);
  if (!d || !end) return out;
  while (d <= end && out.length < MAX_ABSENCE_DAYS) {
    out.push(toDateStr(d));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function cleanReason(value) {
  return String(value == null ? '' : value).trim();
}

function removeUploadedFile(req) {
  const files = [];
  if (req.file && req.file.path) files.push(req.file);
  if (req.files && typeof req.files === 'object') {
    Object.values(req.files).flat().forEach((file) => {
      if (file && file.path) files.push(file);
    });
  }
  for (const file of new Set(files)) fs.unlink(file.path, () => {});
}

function todayDateOnly() {
  return toDateStr(new Date());
}

function requestTypeLabel(requestType) {
  if (requestType === LEAVE_PERMISSION) return 'Leave permission';
  if (requestType === STAFF_LEAVE) return 'Staff leave';
  return 'Absence explanation';
}

function requestLabel(requestType) {
  if (requestType === LEAVE_PERMISSION) return 'leave permission';
  if (requestType === STAFF_LEAVE) return 'leave';
  return 'absence explanation';
}

function canonicalRequestType(rawRequestType, legacyType) {
  const raw = String(rawRequestType || '').trim();
  const legacy = String(legacyType || '').trim();
  if (STUDENT_REQUEST_TYPES.includes(raw)) return raw;
  if (STUDENT_REQUEST_TYPES.includes(legacy)) return legacy;
  if (raw === STAFF_LEAVE || legacy === STAFF_LEAVE) return STAFF_LEAVE;
  if (raw === 'leave' || legacy === 'leave') return LEAVE_PERMISSION;
  if (raw === 'reason' || raw === 'sick_card' || legacyType === 'reason' || legacyType === 'sick_card') {
    return ABSENCE_EXPLANATION;
  }
  return '';
}

function legacyTypeFor(requestType, reasonCategory) {
  if (requestType === LEAVE_PERMISSION || requestType === STAFF_LEAVE) return 'leave';
  if (reasonCategory === 'sick_medical') return 'reason';
  return 'reason';
}

// The notification tray reads persisted rows; the WebSocket frame alone only
// helps a student who already has a tab open. Both submission and every real
// decision write one row, so a retried request cannot create a second copy:
// duplicate submissions are rejected before this helper is reached.
async function createStudentNotification(schoolId, studentId, title, content) {
  if (!studentId) return;
  try {
    const { Notification } = require('../models');
    await Notification.create({
      schoolId,
      type: 'system',
      recipientType: 'student',
      recipientId: studentId,
      title,
      content,
      link: '/student/leave'
    });
  } catch (err) {
    console.error('[absence.js] student notification failed:', err.message);
  }
}

function serializeStudentRequest(request) {
  const row = request && request.toObject ? request.toObject() : (request || {});
  const requestType = requestTypeOf(row);
  const category = reasonCategoryMeta(row.reasonCategory);
  return {
    _id: row._id,
    type: row.type,
    requestType,
    requestTypeLabel: requestTypeLabel(requestType),
    reasonCategory: row.reasonCategory || '',
    reasonCategoryLabel: category ? category.label : '',
    attendanceClassification: category ? category.classification : '',
    dates: row.dates || [],
    fromDate: row.fromDate || '',
    toDate: row.toDate || '',
    reason: row.reason || '',
    status: row.status,
    createdAt: row.createdAt,
    parentApproved: row.parentApproved,
    parentApprovedAt: row.parentApprovedAt,
    parentRemarks: row.parentRemarks || '',
    approved: row.approved,
    approvedByName: row.approvedByName || '',
    approvedAt: row.approvedAt,
    reviewedAt: row.reviewedAt,
    staffRemarks: row.staffRemarks || '',
    rejectionReason: row.rejectionReason || '',
    // A staff member may have raised this on the student's behalf. The name is
    // useful to the student; internal ids and approver lists stay private.
    submittedByStaffName: row.submittedByStaffName || '',
    attendanceSummary: row.attendanceSummary || null,
    attendanceIssue: row.attendanceIssue || '',
    attendanceReconciledAt: row.attendanceReconciledAt || null,
    revokedAt: row.revokedAt || null,
    revokeReason: row.revokeReason || '',
    fileName: row.fileName || '',
    // Never hand out the public /uploads path: the file route checks that the
    // reader owns the request (or is an authorised staff member) first.
    fileUrl: row.filePath ? `/api/absence/${row._id}/file` : ''
  };
}

async function findRequest(req, id) {
  if (!mongoose.isValidObjectId(id)) return null;
  return AbsenceRequest.findOne({ _id: id, schoolId: req.session.school_id });
}

// -------------------- Director leave overview --------------------
// The director's page is a decision workspace, not a requester form. These
// helpers keep every number on it tied to the same school-scoped staff requests
// the director is actually allowed to answer. They are additive: no other
// role's queue or decision rules change.

const DIRECTOR_UPCOMING_DAYS = 14;

function addDaysToDateOnly(value, days) {
  const date = parseDateOnly(value);
  if (!date) return value;
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return toDateStr(date);
}

function monthBounds(rawMonth) {
  const now = new Date();
  const match = /^(\d{4})-(\d{2})$/.exec(String(rawMonth || ''));
  let year = now.getUTCFullYear();
  let month = now.getUTCMonth();
  if (match) {
    const parsedYear = Number(match[1]);
    const parsedMonth = Number(match[2]) - 1;
    if (parsedMonth >= 0 && parsedMonth <= 11 && parsedYear >= 2000 && parsedYear <= 2200) {
      year = parsedYear;
      month = parsedMonth;
    }
  }
  const start = new Date(Date.UTC(year, month, 1));
  const end = new Date(Date.UTC(year, month + 1, 0));
  return {
    key: `${year}-${String(month + 1).padStart(2, '0')}`,
    start: toDateStr(start),
    end: toDateStr(end)
  };
}

// A director may decide a staff request only when the request was addressed to
// the director's desk and the director is not the person who raised it. That is
// exactly the rule canStaffDecide() applies, restated as a database filter so
// the summary and the queue cannot drift apart.
function directorStaffFilter(schoolId, adminId) {
  return {
    schoolId,
    studentId: '',
    staffRequesterId: { $nin: ['', String(adminId)] },
    approverRoles: 'admin'
  };
}

async function staffMetaFor(schoolId, requests) {
  const ids = [...new Set((requests || []).map((row) => String(row.staffRequesterId || '')).filter(Boolean))];
  if (!ids.length) return new Map();
  const staff = await Admin.find({ schoolId, _id: { $in: ids } })
    .select('fullName role department')
    .lean();
  return new Map(staff.map((row) => [String(row._id), row]));
}

function directorRequestRow(row, staffMap, adminId) {
  const meta = staffMap.get(String(row.staffRequesterId || '')) || {};
  const canDecide = row.status === 'pending_approval'
    && (row.approverRoles || []).includes('admin')
    && String(row.staffRequesterId || '') !== String(adminId);
  return {
    _id: String(row._id),
    staffRequesterId: row.staffRequesterId || '',
    requestedByName: meta.fullName || row.requestedByName || '',
    requesterRole: meta.role || row.requestedBy || '',
    requesterDepartment: meta.department || '',
    type: row.type,
    requestType: requestTypeOf(row),
    requestTypeLabel: requestTypeLabel(requestTypeOf(row)),
    reason: row.reason || '',
    fromDate: row.fromDate || '',
    toDate: row.toDate || '',
    status: row.status,
    createdAt: row.createdAt,
    reviewedAt: row.reviewedAt || null,
    approvedByName: row.approvedByName || '',
    staffRemarks: row.staffRemarks || '',
    rejectionReason: row.rejectionReason || '',
    fileUrl: row.filePath ? `/api/absence/${row._id}/file` : '',
    canDecide
  };
}

// The director's dashboard data. Kept as one endpoint so the five cards, the
// pending queue count, and the calendar all read the same records instead of
// re-deriving figures from a page-limited list.
router.get('/director-overview', requireAdmin, async (req, res) => {
  if (!isDirector(req.session)) {
    return res.status(403).json({ error: 'Only the director can open the leave overview.' });
  }
  try {
    const schoolId = req.session.school_id;
    const adminId = String(req.session.admin_id || '');
    const base = directorStaffFilter(schoolId, adminId);
    const today = toDateStr(new Date());
    const horizon = addDaysToDateOnly(today, DIRECTOR_UPCOMING_DAYS);
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    const month = monthBounds(req.query.month);
    const decidedThisMonth = { $gte: monthStart, $lt: nextMonthStart };

    const [
      total,
      pendingApprovals,
      approvedAll,
      rejectedAll,
      approvedThisMonth,
      rejectedThisMonth,
      currentlyOnLeave,
      upcomingAbsences,
      calendarRows
    ] = await Promise.all([
      AbsenceRequest.countDocuments(base),
      AbsenceRequest.countDocuments({ ...base, status: 'pending_approval' }),
      AbsenceRequest.countDocuments({ ...base, status: 'approved' }),
      AbsenceRequest.countDocuments({ ...base, status: 'rejected' }),
      AbsenceRequest.countDocuments({
        ...base,
        status: 'approved',
        $or: [{ approvedAt: decidedThisMonth }, { reviewedAt: decidedThisMonth }]
      }),
      AbsenceRequest.countDocuments({
        ...base,
        status: 'rejected',
        $or: [{ approvedAt: decidedThisMonth }, { reviewedAt: decidedThisMonth }]
      }),
      AbsenceRequest.countDocuments({
        ...base,
        status: 'approved',
        fromDate: { $lte: today },
        toDate: { $gte: today }
      }),
      AbsenceRequest.countDocuments({
        ...base,
        status: 'approved',
        fromDate: { $gt: today, $lte: horizon }
      }),
      AbsenceRequest.find({
        ...base,
        status: { $in: ['approved', 'pending_approval'] },
        fromDate: { $lte: month.end },
        toDate: { $gte: month.start }
      })
        .sort({ fromDate: 1, createdAt: 1 })
        .limit(500)
        .lean()
    ]);

    const staffMap = await staffMetaFor(schoolId, calendarRows);
    res.json({
      summary: {
        total,
        pendingApprovals,
        approvedThisMonth,
        rejectedThisMonth,
        currentlyOnLeave,
        upcomingAbsences,
        approved: approvedAll,
        rejected: rejectedAll
      },
      month: month.key,
      monthStart: month.start,
      monthEnd: month.end,
      today,
      upcomingWindowDays: DIRECTOR_UPCOMING_DAYS,
      calendar: calendarRows.map((row) => directorRequestRow(row, staffMap, adminId))
    });
  } catch (err) {
    console.error('[absence.js] director-overview', err);
    res.status(500).json({ error: 'Could not load the leave overview.' });
  }
});

// Who has to answer a request. Fixed on the server so a request can never be
// addressed to nobody, and so the same request always reaches the same desks:
//
//   a student's request -> the homeroom teacher(s) of that student's own class
//                          plus the academic office
//   a staff request     -> the academic office plus the director
//
// The registrar can raise a request but is deliberately never an approver: the
// registrar asks the director and the academic office for permission, it does not
// hand permission out.
//
// The academic office is itself a requester, so a request the academic office
// raises can never be approved by the academic office. It goes straight to the
// director, the only desk left. Routing it through `['academics','admin']` and
// then filtering self-approval on the decision endpoint was restart-proof but
// leaky: the request appeared in the academics queue with an Approve button even
// though the click was always rejected. Addressing it only to the director keeps
// it out of the academics inbox entirely.
function approverRolesFor(requesterRole, isStudentRequest) {
  if (isStudentRequest) return ['homeroom_teacher', 'academics'];
  if (requesterRole === 'director' || requesterRole === 'admin') return ['academics'];
  if (requesterRole === 'academics') return ['admin'];
  return ['academics', 'admin'];
}

function absenceLabel(value) {
  const requestType = canonicalRequestType(value, value);
  if (requestType === LEAVE_PERMISSION) return 'Leave permission';
  if (requestType === STAFF_LEAVE) return 'Leave';
  return 'Absence explanation';
}

// The homeroom assignment is scoped to this student's own grade and section.
// The same query is used for routing the request and for showing the student
// who will review it, so the name on the page cannot drift from the desk that
// actually receives the notification.
function homeroomAssignmentsFor(schoolId, student) {
  return TeacherAssignment.find({
    schoolId,
    assignmentType: 'homeroom',
    gradeLevel: student && student.grade,
    section: (student && student.section) || null
  });
}

async function homeroomTeachersFor(schoolId, student) {
  if (!student) return [];
  const assignments = await homeroomAssignmentsFor(schoolId, student);
  const ids = [...new Set(assignments.map((a) => String(a.adminId)).filter(Boolean))];
  if (!ids.length) return [];
  const teachers = await Admin.find({ _id: { $in: ids }, schoolId })
    .select('fullName role')
    .sort({ fullName: 1 });
  return teachers.map((teacher) => ({
    name: teacher.fullName || 'Homeroom teacher',
    role: teacher.role
  }));
}

// Tell someone exactly which desk owns the request, so a refused approver knows
// where to send it rather than just being told "no".
function deniedMessage(request) {
  const who = (request.approverRoles || []).map(r => ({
    academics: 'the academic office',
    admin: 'the director',
    homeroom_teacher: "the student's homeroom teacher"
  }[r] || r)).join(' and ');
  const subject = request.studentId
    ? `This absence request can only be approved by ${who}.`
    : `This staff request can only be approved by ${who}.`;
  return `${subject} Your account can view it but not decide.`;
}

// The workspace each approver role works in, so a notification link lands on a
// screen that account can actually open.
function requesterLinkFor(role) {
  return staffAbsencePath(role);
}

// A notification row for one staff member. The WS push alone is not enough: the
// approver may have no tab open, and a request nobody is told about is a request
// that never gets answered.
async function createAdminNotification(schoolId, adminId, title, content, link) {
  if (!adminId) return;
  try {
    const { Notification } = require('../models');
    await Notification.create({
      schoolId, type: 'system', recipientType: 'admin',
      recipientId: String(adminId), title, content, link
    });
  } catch (err) {
    console.error('[absence.js] notification failed:', err.message);
  }
}

// Student creates a sick card or absence reason request.
// By default it goes straight to `pending_approval` (the homeroom teacher is the
// only decider). Pass `requireParentApproval` to insert an optional parent
// countersignature step first.
// Deliver a student request to the two desks that own the decision: the homeroom
// teacher(s) of this student's own class, and the academic office. The previous
// code built a `targetTeachers` array and handed it to notifyAdmins as if it were
// one admin id, so the lookup missed and the request was pushed to nobody.
async function notifyStudentApprovers(request, student, title, subtitle) {
  const schoolId = request.schoolId;
  const payload = { type: 'absence_request', requestId: String(request._id), title, isStaffRequest: false };

  const hroomAssignments = await homeroomAssignmentsFor(schoolId, student);
  const hroomIds = [...new Set(hroomAssignments.map(a => String(a.adminId)).filter(Boolean))];
  for (const id of hroomIds) {
    notifyAdmins(schoolId, payload, id);
    await createAdminNotification(schoolId, id, title, subtitle, staffAbsencePath('homeroom_teacher'));
  }
  await notifyAdminRoles(schoolId, ['academics'], payload, {
    title,
    content: subtitle,
    link: requesterLinkFor('academics')
  });
  return hroomIds.length;
}

// Shared parser for both the student's own form and a staff member raising a
// request for a student from the Students module. Keeping it in one place means
// the two entry points cannot drift on categories, date rules or document rules.
function parseStudentRequestInput(req) {
  const explicitRequestType = cleanReason(req.body.requestType);
  const legacyType = cleanReason(req.body.type);
  const requestType = canonicalRequestType(explicitRequestType, legacyType);
  if (!STUDENT_REQUEST_TYPES.includes(requestType)) {
    return { error: 'Choose Absence Explanation or Leave Permission.' };
  }

  const range = parseDates(req.body.fromDate, req.body.toDate);
  if (!range) {
    return {
      error: `Choose a valid date range. The end date cannot be before the start date, and a request cannot cover more than ${MAX_ABSENCE_DAYS} calendar days.`
    };
  }

  const reason = cleanReason(req.body.reason);
  if (!reason) return { error: 'Please explain the reason for this request.' };
  if (reason.length > MAX_REASON_LENGTH) {
    return { error: `The reason must be ${MAX_REASON_LENGTH} characters or fewer.` };
  }

  const rawCategory = cleanReason(req.body.reasonCategory || req.body.category);
  const strictCategory = Boolean(explicitRequestType) || Boolean(rawCategory);
  let reasonCategory = rawCategory;
  if (!reasonCategory) {
    // Backward compatibility for cached clients that only know `type`. New
    // clients always send a category and are held to it.
    if (!strictCategory && legacyType === 'sick_card') reasonCategory = 'sick_medical';
    else if (!strictCategory) reasonCategory = 'other';
    else return { error: 'Choose a reason category.' };
  }
  if (!REASON_CATEGORY_VALUES.includes(reasonCategory)) {
    return { error: 'Choose a valid reason category.' };
  }

  const today = todayDateOnly();
  if (requestType === ABSENCE_EXPLANATION && strictCategory && range.to > today) {
    return { error: 'An absence explanation can only cover dates that have already occurred.' };
  }
  if (requestType === LEAVE_PERMISSION && range.from < today) {
    return { error: 'Leave permission must start today or later.' };
  }
  if (req.file && requestType === ABSENCE_EXPLANATION && reasonCategory !== 'sick_medical') {
    return { error: 'A medical document can only be attached to a Sick / Medical explanation.' };
  }

  return {
    requestType,
    legacyType: legacyTypeFor(requestType, reasonCategory),
    range,
    dates: dayRange(range.from, range.to),
    reason,
    reasonCategory,
    needsParent: req.body.requireParentApproval === true || req.body.requireParentApproval === 'true'
  };
}

async function findOverlappingRequest({ schoolId, studentId, requestType, from, to, excludeId }) {
  // New rows always have bounds. Very old rows may only have `dates`, so match
  // either shape; otherwise a duplicate against a legacy row would slip past.
  const dates = dayRange(from, to);
  const rows = await AbsenceRequest.find({
    schoolId,
    studentId,
    _id: { $ne: excludeId || null },
    status: { $in: ['pending', 'pending_approval', 'approved'] },
    $or: [
      { fromDate: { $lte: to }, toDate: { $gte: from } },
      { dates: { $in: dates } }
    ]
  }).select('_id requestType type studentId status fromDate toDate').lean();
  return rows.find((row) => requestTypeOf(row) === requestType) || null;
}

function overlapMessage(row, requestType, staffSubmission = false) {
  const who = staffSubmission ? 'This student' : 'You';
  const label = requestLabel(requestType);
  if (row && row.status === 'approved') {
    return `Those dates are already covered by an approved ${label}.`;
  }
  return `${who} already ${who === 'You' ? 'have' : 'has'} a pending ${label} that overlaps these dates. Wait for it to be reviewed before submitting another.`;
}

router.post('/', requireStudent, absenceUploadFields, normalizeAbsenceUpload, verifyAbsenceDocument, async (req, res) => {
  let created = false;
  const reject = (status, error) => {
    removeUploadedFile(req);
    return res.status(status).json({ error });
  };
  try {
    const student = await Student.findOne({
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    }).select('grade section firstName lastName');
    if (!student) return reject(404, 'Student record not found.');

    const input = parseStudentRequestInput(req);
    if (input.error) return reject(400, input.error);

    // A double click, a retried request, or two open tabs must not put an
    // overlapping request in the reviewer's queue twice. The lock is per student
    // and workflow, so two different ranges cannot race past the overlap check.
    const lockKey = `${req.session.school_id}:${req.session.student_id}:${input.requestType}`;
    if (submissionLocks.has(lockKey)) {
      return reject(409, `You already have a ${requestLabel(input.requestType)} submission in progress.`);
    }

    let request;
    submissionLocks.add(lockKey);
    try {
      const duplicate = await findOverlappingRequest({
        schoolId: req.session.school_id,
        studentId: req.session.student_id,
        requestType: input.requestType,
        from: input.range.from,
        to: input.range.to
      });
      if (duplicate) return reject(409, overlapMessage(duplicate, input.requestType));

      request = await AbsenceRequest.create({
        schoolId: req.session.school_id,
        studentId: req.session.student_id,
        dates: input.dates,
        fromDate: input.range.from,
        toDate: input.range.to,
        type: input.legacyType,
        requestType: input.requestType,
        reasonCategory: input.reasonCategory,
        reason: input.reason,
        filePath: req.file ? `/uploads/absence/${req.file.filename}` : '',
        fileName: req.file ? req.file.originalname : '',
        requestedBy: 'student',
        requestedById: req.session.student_id,
        requestedByName: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        approverRoles: approverRolesFor('student', true),
        status: input.needsParent ? 'pending' : 'pending_approval'
      });
      created = true;
    } finally {
      submissionLocks.delete(lockKey);
    }

    const label = requestTypeLabel(input.requestType);
    const category = reasonCategoryMeta(input.reasonCategory);
    const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim();
    // The request is already stored at this point. A notification or socket
    // failure must not turn a successful submission into a 500 that invites the
    // student to retry and then hit the duplicate guard.
    try {
      const notificationTitle = `${label} received`;
      const notificationBody = `Your ${requestLabel(input.requestType)} request for ${input.range.from} to ${input.range.to} is ${input.needsParent ? 'waiting for parent approval' : 'waiting for school review'}.${category ? ` Category: ${category.label}.` : ''}`;
      await createStudentNotification(
        req.session.school_id,
        req.session.student_id,
        notificationTitle,
        notificationBody
      );

      notifyStudents(req.session.school_id, {
        type: 'absence_request',
        requestId: String(request._id),
        title: notificationTitle,
        status: request.status
      }, req.session.student_id);

      if (!input.needsParent) {
        const title = `${label} from ${studentName} (${input.range.from} to ${input.range.to})`;
        await notifyStudentApprovers(
          request,
          student,
          title,
          `${studentName} submitted a ${requestLabel(input.requestType)} request${category ? ` (${category.label})` : ''}.`
        );
      }
    } catch (notificationError) {
      console.error('[absence.js] submission notifications failed:', notificationError.message);
    }

    res.json({ request: serializeStudentRequest(request) });
  } catch (err) {
    if (!created) removeUploadedFile(req);
    console.error('[absence.js] create', err);
    res.status(500).json({ error: 'Could not submit the request. Please try again.' });
  }
});

// Parent approves/rejects (kept for backward compatibility with existing requests).
router.post('/:id/parent-decision', requireParent, async (req, res) => {
  try {
    const request = await findRequest(req, req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found.' });
    if (!(req.parent.studentIds || []).includes(request.studentId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    const decision = req.body.decision === 'approve' ? 'approve' : (req.body.decision === 'reject' ? 'reject' : null);
    if (!decision) return res.status(400).json({ error: 'Decision must be approve or reject.' });
    if (request.status !== 'pending') return res.status(400).json({ error: 'This request is no longer awaiting parent approval.' });

    request.parentApproved = decision === 'approve';
    request.parentApprovedBy = req.parent.username;
    request.parentApprovedAt = new Date();
    request.status = decision === 'approve' ? 'pending_approval' : 'rejected';
    request.parentRemarks = String(req.body.remarks || '').trim().slice(0, MAX_REASON_LENGTH);
    await request.save();

    const parentLabel = requestLabel(requestTypeOf(request));
    const msg = {
      type: 'absence_request', studentId: request.studentId,
      title: decision === 'approve'
        ? `Your ${parentLabel} request (${request.fromDate} to ${request.toDate}) was approved by your parent. Waiting for school approval.`
        : `Your ${parentLabel} request (${request.fromDate} to ${request.toDate}) was declined by your parent.`,
      requestId: String(request._id),
      status: request.status
    };
    notifyStudents(req.session.school_id, msg, request.studentId);
    await createStudentNotification(
      req.session.school_id,
      request.studentId,
      decision === 'approve' ? 'Parent approved your leave request' : 'Parent declined your leave request',
      msg.title
    );
    if (decision === 'approve') {
      // Once the parent signs off the request genuinely needs a school decision, so
      // it goes to the same two desks as the original submission. This used to call
      // notifyAdmins with no target, which pushed it to every teacher in the school,
      // including the ones with no connection to this student.
      const student = await Student.findOne({ studentId: request.studentId, schoolId: req.session.school_id });
      const who = `${request.requestedByName || 'A student'} (${request.fromDate} to ${request.toDate})`;
      if (student) {
        await notifyStudentApprovers(request, student, `Absence approved by parent: ${who}`, `${who} is now waiting on school approval.`);
      } else {
        // Student record gone; the academic office can still look it up by id.
        await notifyAdminRoles(req.session.school_id, ['academics'], { ...msg, subtitle: 'pending final approval' }, {
          title: `Absence approved by parent: ${who}`,
          content: `${who} is now waiting on school approval.`,
          link: requesterLinkFor('academics')
        });
      }
    }

    res.json({ request });
  } catch (err) {
    console.error('[absence.js] parent-decision', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// A staff member (teacher, academic coordinator, registrar) asks for leave or
// absence on their own behalf. There was no endpoint for this at all before, so a
// teacher who was going to be away had no way to tell anyone.
//
// This route only ever *asks*. It records who must answer and notifies them; it
// never approves anything, which is what keeps the registrar's Leave & Absence
// screen a request box rather than a permission button.
router.post('/staff-request', requireAdmin, absenceUploadFields, normalizeAbsenceUpload, verifyAbsenceDocument, async (req, res) => {
  try {
    const { type, fromDate, toDate } = req.body;
    const reason = cleanReason(req.body.reason);
    if (!LEGACY_REQUEST_TYPES.includes(type)) {
      return res.status(400).json({ error: 'Type must be sick_card, reason or leave.' });
    }
    const range = parseDates(fromDate, toDate);
    if (!range) return res.status(400).json({ error: `Choose a valid date range of up to ${MAX_ABSENCE_DAYS} calendar days.` });
    if (!reason) return res.status(400).json({ error: 'Reason is required.' });
    if (reason.length > MAX_REASON_LENGTH) {
      return res.status(400).json({ error: `The reason must be ${MAX_REASON_LENGTH} characters or fewer.` });
    }

    const account = await Admin.findById(req.session.admin_id).select('fullName role');
    if (!account) return res.status(404).json({ error: 'Staff account not found.' });
    const requesterRole = account.role;

    const request = await AbsenceRequest.create({
      schoolId: req.session.school_id,
      studentId: '',
      dates: dayRange(range.from, range.to),
      fromDate: range.from,
      toDate: range.to,
      type,
      requestType: STAFF_LEAVE,
      reason,
      filePath: req.file ? `/uploads/absence/${req.file.filename}` : '',
      fileName: req.file ? req.file.originalname : '',
      requestedBy: requesterRole,
      requestedById: String(req.session.admin_id),
      requestedByName: account.fullName || '',
      staffRequesterId: String(req.session.admin_id),
      approverRoles: approverRolesFor(requesterRole, false),
      status: 'pending_approval'
    });

    const label = type === 'leave' ? 'Leave' : absenceLabel(type);
    const title = `${label} request from ${account.fullName} (${range.from} → ${range.to})`;
    const payload = { type: 'absence_request', requestId: String(request._id), title, isStaffRequest: true };

    await notifyAdminRoles(req.session.school_id, request.approverRoles, payload, {
      title,
      content: `${account.fullName} (${requesterRole.replace(/_/g, ' ')}) asked for ${label.toLowerCase()}.`,
      link: requesterLinkFor(request.approverRoles.includes('academics') ? 'academics' : 'admin')
    });

    await logAudit({
      schoolId: req.session.school_id, actorType: requesterRole, actorId: req.session.admin_id,
      action: 'absence_request', targetType: 'absenceRequest', targetId: String(request._id),
      details: { from: range.from, to: range.to, approverRoles: request.approverRoles }
    });

    res.json({ request });
  } catch (err) {
    removeUploadedFile(req);
    console.error('[absence.js] staff-request', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The signed-in staff member's own requests. Separate from /all so a teacher sees
// what they asked for without being handed the whole school's queue.
router.get('/my-requests', requireAdmin, async (req, res) => {
  try {
    const requests = await AbsenceRequest.find({
      schoolId: req.session.school_id,
      staffRequesterId: String(req.session.admin_id)
    }).sort({ createdAt: -1 }).limit(200);
    // Even a staff member's own list should not teach a client to build raw
    // /uploads URLs; the owner-checked attachment route is the only way back in.
    res.json({
      requests: requests.map((request) => {
        const row = request.toObject();
        row.fileUrl = row.filePath ? `/api/absence/${row._id}/file` : '';
        delete row.filePath;
        return row;
      })
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Check if staff can decide on a request.
//
// The rule is read off the request itself (`approverRoles`, stamped server-side
// when it was raised) rather than from the decider's role alone:
//   student request -> homeroom teacher of that student's class, academic office
//   staff request   -> academic office, director
// The director is therefore read-only on student requests, exactly as before,
// while still owning staff requests. A homeroom teacher still has to actually
// teach the class: the role alone is not enough.
//
// Nobody can approve their own request, even if their role is an approver for
// that queue. Without this gate the academic office could walk straight past the
// role-based routing and sign its own leave.
async function canStaffDecide(req, request) {
  if (request.staffRequesterId && request.staffRequesterId === String(req.session.admin_id)) return false;
  const role = req.session.liveRole || req.session.role;
  if (!(request.approverRoles || []).includes(role)) return false;
  if (role === 'academics' || isDirector(req.session)) return true;
  if (!isHomeroomTeacher(req.session)) return false;
  if (!request.studentId) return false;
  const student = await Student.findOne({ schoolId: req.session.school_id, studentId: request.studentId }).select('grade section');
  if (!student) return false;
  const assignment = await TeacherAssignment.findOne({
    schoolId: req.session.school_id, adminId: req.session.admin_id,
    assignmentType: 'homeroom', gradeLevel: student.grade, section: student.section || null
  });
  return !!assignment;
}

// Final decision on a request. Whoever the request was addressed to may answer;
// the outcome is recorded once and both requester and co-approvers are told.
router.post('/:id/decision', requireAdmin, async (req, res) => {
  try {
    const request = await findRequest(req, req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found.' });
    const decision = req.body.decision === 'approve'
      ? 'approve'
      : (req.body.decision === 'reject' ? 'reject' : null);
    if (!decision) return res.status(400).json({ error: 'Decision must be approve or reject.' });
    if (request.status !== 'pending_approval') {
      return res.status(400).json({ error: 'Only pending requests can be decided. Status: ' + request.status });
    }
    if (!(await canStaffDecide(req, request))) {
      return res.status(403).json({ error: deniedMessage(request) });
    }

    const actorRole = req.session.liveRole || req.session.role;
    const approvedByName = req.admin?.fullName || req.session.full_name || '';
    const remarks = String(req.body.remarks || '').trim().slice(0, MAX_REASON_LENGTH);
    const decidedAt = new Date();
    const update = {
      approved: decision === 'approve',
      approvedBy: String(req.session.admin_id),
      approvedByName,
      approvedAt: decidedAt,
      reviewedBy: String(req.session.admin_id),
      reviewedAt: decidedAt,
      rejectionReason: decision === 'reject' ? remarks : '',
      staffRemarks: remarks,
      status: decision === 'approve' ? 'approved' : 'rejected'
    };

    // Conditional update: two reviewers clicking at the same moment cannot both
    // record a decision. The second request gets the same "already decided"
    // answer a retry would receive.
    const updated = await AbsenceRequest.findOneAndUpdate(
      { _id: request._id, schoolId: req.session.school_id, status: 'pending_approval' },
      { $set: update },
      { returnDocument: 'after' }
    );
    if (!updated) {
      return res.status(400).json({ error: 'This request was already decided. Refresh to see the outcome.' });
    }

    const requestType = requestTypeOf(updated);
    const label = requestTypeLabel(requestType);
    const category = reasonCategoryMeta(updated.reasonCategory);
    let attendance = null;
    let attendanceIssue = '';

    // Only student requests touch attendance: Attendance is keyed by studentId,
    // so a teacher's approved leave has nowhere to be written. An approved leave
    // marks applicable school days as granted_leave; an approved explanation
    // leaves the day absent and adds the approved classification beside it.
    if (decision === 'approve' && updated.studentId) {
      try {
        attendance = requestType === LEAVE_PERMISSION
          ? await applyApprovedLeave({
            schoolId: req.session.school_id,
            studentId: updated.studentId,
            request: updated,
            actorType: actorRole,
            actorId: req.session.admin_id
          })
          : await applyApprovedExplanation({
            schoolId: req.session.school_id,
            studentId: updated.studentId,
            request: updated,
            actorType: actorRole,
            actorId: req.session.admin_id
          });
        updated.attendanceSummary = attendance;
        updated.attendanceReconciledAt = new Date();
        const conflictCount = (attendance.conflicts || []).length;
        const missingCount = (attendance.missing || []).length;
        if (conflictCount || missingCount) {
          const parts = [];
          if (conflictCount) parts.push(`${conflictCount} attendance ${conflictCount === 1 ? 'record was' : 'records were'} preserved because they already showed another status`);
          if (missingCount) parts.push(`${missingCount} ${missingCount === 1 ? 'day had' : 'days had'} no attendance record to classify`);
          attendanceIssue = `${parts.join('; ')}. A reviewer can reconcile those dates.`;
          updated.attendanceIssue = attendanceIssue;
        }
        await updated.save();
      } catch (attendanceError) {
        console.error('[absence.js] attendance reconciliation failed:', attendanceError);
        updated.attendanceIssue = 'The decision was saved, but attendance could not be reconciled automatically. Please ask the attendance office to review it.';
        await updated.save();
      }
    }

    let outcome;
    if (decision === 'reject') {
      outcome = `Your ${requestLabel(requestType)} request (${updated.fromDate} to ${updated.toDate}) was declined by ${approvedByName}.${remarks ? ' Reason: ' + remarks : ''} Your attendance record was not changed.`;
    } else if (requestType === LEAVE_PERMISSION) {
      const applied = attendance ? attendance.appliedDates.length : 0;
      outcome = `Your leave permission (${updated.fromDate} to ${updated.toDate}) was approved by ${approvedByName}. ${applied} applicable school ${applied === 1 ? 'day was' : 'days were'} marked as permitted leave.${attendanceIssue ? ' ' + attendanceIssue : ''}`;
    } else if (requestType === ABSENCE_EXPLANATION) {
      outcome = `Your absence explanation (${updated.fromDate} to ${updated.toDate}) was approved by ${approvedByName}. The attendance record remains an absence${category ? ` and is classified as ${category.label}` : ''}.${attendanceIssue ? ' ' + attendanceIssue : ''}`;
    } else {
      outcome = `Your leave request (${updated.fromDate} to ${updated.toDate}) was approved by ${approvedByName}.`;
    }

    const msg = {
      type: 'absence_request',
      title: outcome,
      requestId: String(updated._id),
      isStaffRequest: !updated.studentId,
      status: updated.status
    };

    // Tell the requester, then tell the co-approvers so the other desk that was
    // asked sees the outcome instead of opening a request that is already closed.
    if (updated.studentId) {
      notifyStudents(req.session.school_id, msg, updated.studentId);
      await createStudentNotification(
        req.session.school_id,
        updated.studentId,
        decision === 'approve' ? `${label} approved` : `${label} declined`,
        outcome
      );
    } else if (updated.staffRequesterId) {
      notifyAdmins(req.session.school_id, msg, updated.staffRequesterId);
      await createAdminNotification(
        req.session.school_id, updated.staffRequesterId,
        decision === 'approve' ? 'Leave approved' : 'Leave declined',
        outcome,
        staffAbsencePath(updated.requestedBy)
      );
    }
    notifyAdminRoles(
      req.session.school_id,
      (updated.approverRoles || []).filter(r => r !== actorRole),
      { type: 'absence_request', requestId: String(updated._id), title: `Decided: ${outcome}`, status: updated.status, isStaffRequest: !updated.studentId },
      { title: 'Request decided', content: outcome, link: requesterLinkFor('academics') }
    ).catch(() => {});

    if (decision === 'approve' && updated.studentId) {
      const { Parent } = require('../models');
      const parents = await Parent.find({ schoolId: req.session.school_id, studentIds: updated.studentId });
      parents.forEach(p => notifyParents(req.session.school_id, msg, p.username));
    }

    await logAudit({
      schoolId: req.session.school_id, actorType: actorRole, actorId: req.session.admin_id,
      action: `absence_${decision}`, targetType: 'absenceRequest', targetId: String(updated._id),
      details: {
        studentId: updated.studentId,
        from: updated.fromDate,
        to: updated.toDate,
        requestType,
        reasonCategory: updated.reasonCategory || '',
        staffRequest: !updated.studentId,
        attendance: attendance ? {
          applied: attendance.appliedDates,
          conflicts: attendance.conflicts,
          missing: attendance.missing,
          skipped: attendance.skippedDates
        } : null
      }
    });
    res.json({ request: updated, attendance });
  } catch (err) {
    console.error('[absence.js] decision', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Revoke an approved student request and restore the attendance it changed. This
// is deliberately separate from a rejection: a rejection means the request never
// granted anything, while a revocation undoes an approval that already applied.
router.post('/:id/revoke', requireAdmin, async (req, res) => {
  try {
    const request = await findRequest(req, req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found.' });
    if (request.status !== 'approved') {
      return res.status(400).json({ error: 'Only an approved request can be revoked.' });
    }
    if (!(await canStaffDecide(req, request))) {
      return res.status(403).json({ error: deniedMessage(request) });
    }
    if (!request.studentId) {
      return res.status(400).json({ error: 'Staff leave has no attendance record to restore.' });
    }

    const actorRole = req.session.liveRole || req.session.role;
    const reason = String(req.body.reason || '').trim().slice(0, MAX_REASON_LENGTH);
    const revocation = await revokeAttendance({
      schoolId: req.session.school_id,
      studentId: request.studentId,
      request,
      actorType: actorRole,
      actorId: req.session.admin_id,
      reason
    });
    request.status = 'revoked';
    request.revokedAt = new Date();
    request.revokedBy = String(req.session.admin_id);
    request.revokedByName = req.admin?.fullName || req.session.full_name || '';
    request.revokeReason = reason;
    request.attendanceSummary = { ...request.attendanceSummary, revocation };
    request.attendanceReconciledAt = new Date();
    await request.save();

    const label = requestTypeLabel(requestTypeOf(request));
    const outcome = `${label} for ${request.fromDate} to ${request.toDate} was revoked by ${request.revokedByName}.${reason ? ' Reason: ' + reason : ''}`;
    if (request.studentId) {
      notifyStudents(req.session.school_id, {
        type: 'absence_request', title: outcome, requestId: String(request._id), status: 'revoked'
      }, request.studentId);
      await createStudentNotification(
        req.session.school_id, request.studentId, `${label} revoked`, outcome
      );
    }
    await logAudit({
      schoolId: req.session.school_id, actorType: actorRole, actorId: req.session.admin_id,
      action: 'absence_revoke', targetType: 'absenceRequest', targetId: String(request._id),
      details: { studentId: request.studentId, from: request.fromDate, to: request.toDate, reason, revocation }
    });
    res.json({ request, revocation });
  } catch (err) {
    console.error('[absence.js] revoke', err);
    res.status(500).json({ error: 'Could not revoke the request.' });
  }
});

// Sick cards are private medical documents. The raw /uploads/absence path is
// no longer served (index.js refuses it); this route checks the reader first.
// A student may fetch their own, a parent one of their linked children, and
// staff only a request they are entitled to see in their queue.
function requireAbsenceFileViewer(req, res, next) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload) return res.status(401).json({ error: 'Unauthorized.' });
  if (payload.portal === 'admin') return requireAdmin(req, res, next);
  if (payload.portal === 'student' || payload.portal === 'parent') {
    return requireStudentOrParent(req, res, next);
  }
  return res.status(403).json({ error: 'Forbidden.' });
}

async function canStaffViewRequest(req, request) {
  const role = req.session.liveRole || req.session.role;
  const adminId = String(req.session.admin_id || '');
  if (request.staffRequesterId && request.staffRequesterId === adminId) return true;
  // Staff requests have no student class to scope by: only the two desks that
  // decide them may open the attachment.
  if (!request.studentId) return role === 'admin' || role === 'academics';
  // The registrar reads the student queue but cannot decide it; the director
  // and academic office oversee it. All three already see the row in /all.
  if (role === 'admin' || role === 'academics' || role === 'registrar') return true;
  if (role !== 'homeroom_teacher') return false;
  if (!(request.approverRoles || []).includes('homeroom_teacher')) return false;
  const student = await Student.findOne({
    schoolId: req.session.school_id,
    studentId: request.studentId
  }).select('grade section');
  if (!student) return false;
  const assignment = await TeacherAssignment.findOne({
    schoolId: req.session.school_id,
    adminId: req.session.admin_id,
    assignmentType: 'homeroom',
    gradeLevel: student.grade,
    section: student.section || null
  });
  return !!assignment;
}

router.get('/:id/file', requireAbsenceFileViewer, async (req, res) => {
  try {
    const request = await findRequest(req, req.params.id);
    if (!request) return res.status(404).json({ error: 'Request not found.' });

    if (req.session.portal === 'student' && request.studentId !== req.session.student_id) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (req.session.portal === 'parent' && !(req.parent.studentIds || []).includes(request.studentId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (req.session.portal === 'admin' && !(await canStaffViewRequest(req, request))) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (!request.filePath) return res.status(404).json({ error: 'This request has no attachment.' });

    const filename = path.basename(request.filePath);
    const absolute = path.resolve(__dirname, '..', '..', 'uploads', 'absence', filename);
    if (!fs.existsSync(absolute)) return res.status(404).json({ error: 'Attachment not found.' });
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    return res.sendFile(absolute);
  } catch (err) {
    console.error('[absence.js] file', err);
    return res.status(500).json({ error: 'Could not open the attachment.' });
  }
});

// Student's own requests, plus the real review context for the form. The
// reviewer names are limited to the student's own homeroom assignment; no
// other class, staff id, approver list or private review metadata is exposed.
router.get('/my', requireStudent, async (req, res) => {
  try {
    const [requests, student] = await Promise.all([
      AbsenceRequest.find({
        schoolId: req.session.school_id,
        studentId: req.session.student_id
      }).sort({ createdAt: -1 }).limit(300),
      Student.findOne({
        schoolId: req.session.school_id,
        studentId: req.session.student_id
      }).select('grade section stream')
    ]);
    const homeroomTeachers = await homeroomTeachersFor(req.session.school_id, student);
    res.json({
      requests: requests.map(serializeStudentRequest),
      context: {
        homeroomTeachers,
        academicOfficeReviews: true,
        maxReasonLength: MAX_REASON_LENGTH,
        maxRangeDays: MAX_ABSENCE_DAYS,
        maxFileMb: PHOTO_MB,
        today: todayDateOnly(),
        supportedTypes: [...STUDENT_REQUEST_TYPES, ...LEGACY_REQUEST_TYPES],
        requestTypes: [
          { value: ABSENCE_EXPLANATION, label: 'Absence Explanation' },
          { value: LEAVE_PERMISSION, label: 'Leave Permission' }
        ],
        reasonCategories: REASON_CATEGORIES,
        homeroom: student ? { grade: student.grade, section: student.section || '', stream: student.stream || '' } : null
      }
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Requests linked to a parent's children.
router.get('/family', requireParent, async (req, res) => {
  try {
    const ids = req.parent.studentIds || [];
    const requests = await AbsenceRequest.find({ schoolId: req.session.school_id, studentId: { $in: ids } }).sort({ createdAt: -1 });
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: ids } }).select('firstName lastName studentId grade');
    const sMap = {};
    students.forEach(s => { sMap[s.studentId] = `${s.firstName} ${s.lastName}`; });
    res.json({
      requests: requests.map((r) => ({
        ...serializeStudentRequest(r),
        studentName: sMap[r.studentId] || r.studentId
      }))
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// All requests for staff (filterable). Scope is enforced at decision time by
// canStaffDecide, and each row carries the roles it is addressed to so a screen
// can label the queue instead of guessing from the status alone.
router.get('/all', requireAdmin, async (req, res) => {
  try {
    const viewerRole = req.session.liveRole || req.session.role;
    const filter = { schoolId: req.session.school_id };
    if (req.query.status) {
      // A reviewer's "Pending" chip means both the optional parent countersign
      // step and the school queue; the old exact `pending` value stays available
      // for screens that explicitly want only the parent step.
      filter.status = req.query.status === 'pending'
        ? { $in: ['pending', 'pending_approval'] }
        : req.query.status;
    }
    if (req.query.studentId) filter.studentId = String(req.query.studentId);
    if (req.query.reasonCategory) filter.reasonCategory = String(req.query.reasonCategory);
    if (req.query.from || req.query.to) {
      const range = {};
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.from || ''))) range.$gte = String(req.query.from);
      if (/^\d{4}-\d{2}-\d{2}$/.test(String(req.query.to || ''))) range.$lte = String(req.query.to);
      if (Object.keys(range).length) {
        filter.fromDate = range;
      }
    }
    if (req.query.requestType) {
      const wanted = canonicalRequestType(req.query.requestType, req.query.requestType);
      if (wanted === LEAVE_PERMISSION) {
        filter.$and = [{
          $or: [
            { requestType: LEAVE_PERMISSION },
            { requestType: { $exists: false }, type: 'leave', studentId: { $nin: ['', null] } }
          ]
        }];
      } else if (wanted === ABSENCE_EXPLANATION) {
        filter.$and = [{
          $or: [
            { requestType: ABSENCE_EXPLANATION },
            { requestType: { $exists: false }, type: { $in: ['reason', 'sick_card'] } }
          ]
        }];
      } else if (wanted === STAFF_LEAVE) {
        filter.$and = [{
          $or: [
            { requestType: STAFF_LEAVE },
            { requestType: { $exists: false }, studentId: { $in: ['', null] } }
          ]
        }];
      }
    }
    if (req.query.scope === 'mine') filter.staffRequesterId = String(req.session.admin_id);
    // A registrar only ever reads the student queue; it is not handed other
    // people's staff requests, and its own raised requests belong in the
    // "My requests" box (they are that requester's history, not a queue it
    // has to decide) — same rule the academic office now gets on the client.
    if (req.query.scope === 'incoming') filter.approverRoles = viewerRole;
    else if (viewerRole === 'registrar') {
      filter.requestedBy = 'student';
    }
    const requests = await AbsenceRequest.find(filter).sort({ createdAt: -1 }).limit(200);
    const ids = [...new Set(requests.map(r => r.studentId).filter(Boolean))];
    const students = ids.length
      ? await Student.find({ schoolId: req.session.school_id, studentId: { $in: ids } }).select('firstName lastName studentId grade section stream')
      : [];
    const sMap = {};
    students.forEach(s => { sMap[s.studentId] = s; });

    // Staff requests only store the requester's name and role as they were when
    // the request was raised. Joining the live staff row adds the department and
    // current role the director's queue needs, without exposing private profile
    // fields or changing the row shape any other role already consumes.
    const staffIds = [...new Set(requests.map(r => String(r.staffRequesterId || '')).filter(Boolean))];
    const staffRows = staffIds.length
      ? await Admin.find({ schoolId: req.session.school_id, _id: { $in: staffIds } })
        .select('fullName role department')
        .lean()
      : [];
    const staffMap = new Map(staffRows.map(row => [String(row._id), row]));

    // A homeroom teacher is only an approver for their own class. canStaffDecide
    // already enforces that on the decision endpoint, but without it here the queue
    // rendered Approve/Decline buttons for other classes' students that were then
    // rejected on click, so the flag is resolved from the same rule.
    let hroomScope = null;
    if (viewerRole === 'homeroom_teacher') {
      const assign = await TeacherAssignment.findOne({
        schoolId: req.session.school_id,
        adminId: req.session.admin_id,
        assignmentType: 'homeroom'
      });
      hroomScope = assign ? { gradeLevel: assign.gradeLevel, section: assign.section || null } : { none: true };
    }

    // A student request goes to the homeroom of that class only. scope=incoming
    // is role-level, so without this every homeroom teacher in the school would
    // queue up each other class's student requests; they are filtered to the
    // class they actually own. Staff requests never carry the homeroom role,
    // so the mapping already leaves only student rows at this point.
    let mapped = requests.map(r => {
      const s = sMap[r.studentId];
      const staff = staffMap.get(String(r.staffRequesterId || ''));
      const isApprover = (r.approverRoles || []).includes(viewerRole);
      const isSelf = r.staffRequesterId && r.staffRequesterId === String(req.session.admin_id);
      let canDecide = !isSelf && isApprover && r.status === 'pending_approval';
      if (canDecide && hroomScope) {
        if (hroomScope.none || !s) canDecide = false;
        else if (String(s.grade) !== String(hroomScope.gradeLevel)) canDecide = false;
        else if (hroomScope.section && s.section && String(s.section) !== String(hroomScope.section)) canDecide = false;
      }
      const rowRequestType = requestTypeOf(r);
      const category = reasonCategoryMeta(r.reasonCategory);
      const row = {
        ...r.toObject(),
        requestType: rowRequestType,
        requestTypeLabel: requestTypeLabel(rowRequestType),
        reasonCategory: r.reasonCategory || '',
        reasonCategoryLabel: category ? category.label : '',
        attendanceClassification: category ? category.classification : '',
        studentName: s ? `${s.firstName} ${s.lastName}` : (staff?.fullName || r.requestedByName || r.studentId || ''),
        grade: s ? s.grade : null,
        section: s ? s.section : '',
        // A staff row has no student on it, so the table needs the requester's
        // job title and department to stay readable.
        requesterRole: staff?.role || r.requestedBy,
        requesterDepartment: staff?.department || '',
        isStaffRequest: !r.studentId,
        canDecide,
        fileUrl: r.filePath ? `/api/absence/${r._id}/file` : ''
      };
      delete row.filePath;
      return row;
    });
    // Nobody's own request belongs in their queue. The academic office's leave
    // coming straight back to itself is the case that made this visible, but the
    // rule is general: your history is the "My requests" box, not a row sitting in
    // front of you as though it were waiting on your answer. canStaffDecide already
    // refuses the decision server-side; this keeps the screen honest too.
    mapped = mapped.filter(row => !(row.staffRequesterId && row.staffRequesterId === String(req.session.admin_id)));

    if (viewerRole === 'homeroom_teacher') {
      mapped = mapped.filter(row => {
        if (row.isStaffRequest) return false;
        if (!hroomScope || hroomScope.none || row.grade == null) return false;
        if (String(row.grade) !== String(hroomScope.gradeLevel)) return false;
        if (hroomScope.section && row.section && String(row.section) !== String(hroomScope.section)) return false;
        return true;
      });
    }

    const search = String(req.query.search || '').trim().toLowerCase();
    if (search) {
      mapped = mapped.filter((row) => [
        row.studentName,
        row.studentId,
        row.requestedByName,
        row.requestTypeLabel,
        row.reasonCategoryLabel,
        row.reason,
        row.fromDate,
        row.toDate
      ].filter(Boolean).join(' ').toLowerCase().includes(search));
    }

    res.json({ requests: mapped });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Staff assistance from the Students module ----------
// Authorised staff can raise the same two student workflows for a student they
// can already see. The request is still a student request: it goes to the
// student's homeroom teacher and the academic office, and the staff member who
// raised it is excluded from deciding it (staffRequesterId powers that guard).

async function staffCanAccessStudent(req, student) {
  if (!student) return false;
  const role = req.session.liveRole || req.session.role;
  if (role === 'admin' || role === 'director' || role === 'academics' || role === 'registrar') {
    return true;
  }
  if (role !== 'homeroom_teacher' && role !== 'subject_teacher') return false;
  const assignmentFilter = {
    schoolId: req.session.school_id,
    adminId: req.session.admin_id,
    gradeLevel: student.grade,
    section: student.section || null
  };
  if (role === 'homeroom_teacher') assignmentFilter.assignmentType = 'homeroom';
  return Boolean(await TeacherAssignment.exists(assignmentFilter));
}

async function staffStudentFilter(req) {
  const role = req.session.liveRole || req.session.role;
  if (role === 'admin' || role === 'director' || role === 'academics' || role === 'registrar') {
    return { schoolId: req.session.school_id };
  }
  if (role !== 'homeroom_teacher' && role !== 'subject_teacher') return null;
  const assignments = await TeacherAssignment.find({
    schoolId: req.session.school_id,
    adminId: req.session.admin_id,
    ...(role === 'homeroom_teacher' ? { assignmentType: 'homeroom' } : {})
  }).select('gradeLevel section').lean();
  if (!assignments.length) return { schoolId: req.session.school_id, studentId: { $in: [] } };
  return {
    schoolId: req.session.school_id,
    $or: assignments.map((assignment) => ({
      grade: assignment.gradeLevel,
      section: assignment.section || ''
    }))
  };
}

router.get('/students', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_VIEW), async (req, res) => {
  try {
    const scope = await staffStudentFilter(req);
    if (!scope) return res.status(403).json({ error: 'You do not have access to student records.' });
    const filter = { ...scope };
    const search = String(req.query.search || '').trim();
    if (search) {
      const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      filter.$and = [
        ...(filter.$and || []),
        {
          $or: [
            { firstName: new RegExp(safe, 'i') },
            { lastName: new RegExp(safe, 'i') },
            { studentId: new RegExp(safe, 'i') }
          ]
        }
      ];
    }
    if (req.query.grade) filter.grade = Number(req.query.grade);
    if (req.query.section) filter.section = String(req.query.section);
    const students = await Student.find(filter)
      .select('studentId firstName lastName grade section stream status')
      .sort({ grade: 1, section: 1, firstName: 1, lastName: 1 })
      .limit(150)
      .lean();
    res.json({
      students: students.map((student) => ({
        studentId: student.studentId,
        name: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        firstName: student.firstName || '',
        lastName: student.lastName || '',
        grade: student.grade,
        section: student.section || '',
        stream: student.stream || '',
        status: student.status || 'active'
      }))
    });
  } catch (err) {
    console.error('[absence.js] students picker', err);
    res.status(500).json({ error: 'Could not load students.' });
  }
});

router.get('/student-requests', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_VIEW), async (req, res) => {
  try {
    const studentId = String(req.query.studentId || '');
    const student = await Student.findOne({
      schoolId: req.session.school_id,
      studentId
    }).select('studentId firstName lastName grade section stream');
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    if (!(await staffCanAccessStudent(req, student))) {
      return res.status(403).json({ error: 'You cannot view this student\'s absence records.' });
    }
    const requests = await AbsenceRequest.find({
      schoolId: req.session.school_id,
      studentId
    }).sort({ createdAt: -1 }).limit(100);
    res.json({
      student: {
        studentId: student.studentId,
        name: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        grade: student.grade,
        section: student.section || '',
        stream: student.stream || ''
      },
      requests: requests.map(serializeStudentRequest),
      context: {
        today: todayDateOnly(),
        maxReasonLength: MAX_REASON_LENGTH,
        maxRangeDays: MAX_ABSENCE_DAYS,
        maxFileMb: PHOTO_MB,
        supportedTypes: [...STUDENT_REQUEST_TYPES],
        requestTypes: [
          { value: ABSENCE_EXPLANATION, label: 'Absence Explanation' },
          { value: LEAVE_PERMISSION, label: 'Leave Permission' }
        ],
        reasonCategories: REASON_CATEGORIES
      }
    });
  } catch (err) {
    console.error('[absence.js] student-requests', err);
    res.status(500).json({ error: 'Could not load the student\'s absence records.' });
  }
});

router.post('/student-request', requireAdmin, requirePermission(PERMISSIONS.STUDENTS_VIEW), absenceUploadFields, normalizeAbsenceUpload, verifyAbsenceDocument, async (req, res) => {
  let created = false;
  const reject = (status, error) => {
    removeUploadedFile(req);
    return res.status(status).json({ error });
  };
  try {
    const studentId = String(req.body.studentId || '');
    const student = await Student.findOne({
      schoolId: req.session.school_id,
      studentId
    }).select('studentId firstName lastName grade section');
    if (!student) return reject(404, 'Student not found.');
    if (!(await staffCanAccessStudent(req, student))) {
      return reject(403, 'You cannot submit an absence request for this student.');
    }

    const input = parseStudentRequestInput(req);
    if (input.error) return reject(400, input.error);

    const lockKey = `${req.session.school_id}:${studentId}:${input.requestType}:staff`;
    if (submissionLocks.has(lockKey)) {
      return reject(409, 'Another request for this student is being submitted right now.');
    }

    let request;
    submissionLocks.add(lockKey);
    try {
      const duplicate = await findOverlappingRequest({
        schoolId: req.session.school_id,
        studentId,
        requestType: input.requestType,
        from: input.range.from,
        to: input.range.to
      });
      if (duplicate) return reject(409, overlapMessage(duplicate, input.requestType, true));

      const account = await Admin.findById(req.session.admin_id).select('fullName role').lean();
      const staffName = account?.fullName || req.session.full_name || '';
      const staffRole = account?.role || req.session.liveRole || req.session.role || '';
      request = await AbsenceRequest.create({
        schoolId: req.session.school_id,
        studentId,
        dates: input.dates,
        fromDate: input.range.from,
        toDate: input.range.to,
        type: input.legacyType,
        requestType: input.requestType,
        reasonCategory: input.reasonCategory,
        reason: input.reason,
        filePath: req.file ? `/uploads/absence/${req.file.filename}` : '',
        fileName: req.file ? req.file.originalname : '',
        // The student is the requester so the normal student queue applies.
        // staffRequesterId records who actually submitted it and prevents that
        // staff member from approving their own submission.
        requestedBy: 'student',
        requestedById: studentId,
        requestedByName: `${student.firstName || ''} ${student.lastName || ''}`.trim(),
        staffRequesterId: String(req.session.admin_id),
        submittedByStaffId: String(req.session.admin_id),
        submittedByStaffName: staffName,
        submittedByStaffRole: staffRole,
        approverRoles: approverRolesFor('student', true),
        status: input.needsParent ? 'pending' : 'pending_approval'
      });
      created = true;
    } finally {
      submissionLocks.delete(lockKey);
    }

    const label = requestTypeLabel(input.requestType);
    const category = reasonCategoryMeta(input.reasonCategory);
    const studentName = `${student.firstName || ''} ${student.lastName || ''}`.trim();
    const submittedBy = request.submittedByStaffName || 'A staff member';
    try {
      await createStudentNotification(
        req.session.school_id,
        studentId,
        `${label} submitted for you`,
        `${submittedBy} submitted a ${requestLabel(input.requestType)} request for ${input.range.from} to ${input.range.to}.${category ? ` Category: ${category.label}.` : ''} It is waiting for school review.`
      );
      notifyStudents(req.session.school_id, {
        type: 'absence_request',
        requestId: String(request._id),
        title: `${label} submitted for you`,
        status: request.status
      }, studentId);
      if (!input.needsParent) {
        await notifyStudentApprovers(
          request,
          student,
          `${label} for ${studentName} (${input.range.from} to ${input.range.to})`,
          `${submittedBy} submitted a ${requestLabel(input.requestType)} request${category ? ` (${category.label})` : ''} for ${studentName}.`
        );
      }
    } catch (notificationError) {
      console.error('[absence.js] staff student submission notifications failed:', notificationError.message);
    }

    await logAudit({
      schoolId: req.session.school_id,
      actorType: request.submittedByStaffRole || 'staff',
      actorId: req.session.admin_id,
      action: 'absence_request_on_behalf',
      targetType: 'absenceRequest',
      targetId: String(request._id),
      details: {
        studentId,
        from: input.range.from,
        to: input.range.to,
        requestType: input.requestType,
        reasonCategory: input.reasonCategory
      }
    });

    res.json({ request: serializeStudentRequest(request) });
  } catch (err) {
    if (!created) removeUploadedFile(req);
    console.error('[absence.js] student-request', err);
    res.status(500).json({ error: 'Could not submit the request for this student.' });
  }
});

// ---------- Family-attendance alerts (absences & lateness) ----------
// The register (features.js) writes an AttendanceNotice and pings the family
// when a child is marked absent or late. These endpoints are the family's side
// and the school's follow-up side of the same rows.

function isYmd(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(String(value || ''));
}

function dayBefore(value, days) {
  if (!isYmd(value)) return value;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(year, month - 1, day);
  date.setDate(date.getDate() - days);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function attendanceNoticeState(notice) {
  if (notice.notificationStatus) {
    return {
      status: notice.notificationStatus,
      channels: notice.notificationChannels || [],
      detail: notice.notificationDetail || '',
      lastAttemptAt: notice.lastNotifiedAt || notice.notifiedAt || null
    };
  }
  if (notice.notifiedAt) {
    return { status: 'sent', channels: ['inApp'], detail: 'Legacy delivery record', lastAttemptAt: notice.notifiedAt };
  }
  return { status: 'pending', channels: [], detail: 'No delivery attempt recorded', lastAttemptAt: null };
}

router.get('/attendance-alerts', requireParent, async (req, res) => {
  try {
    const ids = req.parent.studentIds || [];
    const notices = await AttendanceNotice
      .find({ schoolId: req.session.school_id, studentId: { $in: ids }, resolvedAt: null })
      .sort({ date: -1 }).limit(200).lean();
    const students = await Student.find({ schoolId: req.session.school_id, studentId: { $in: ids } })
      .select('studentId firstName lastName grade section');
    const sMap = {};
    students.forEach(s => { sMap[s.studentId] = s; });
    res.json({
      alerts: notices.map(n => {
        const s = sMap[n.studentId];
        return {
          ...n,
          studentName: s ? `${s.firstName} ${s.lastName}` : n.studentId,
          grade: s ? s.grade : null,
          section: s ? s.section : '',
          notification: attendanceNoticeState(n)
        };
      })
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// The school's side of the same notices. The register raises the alert, the
// family answers it -- and until now nobody on staff could read the answer, so
// the office phoned home about absences the family had already explained.
router.get('/attendance-alerts/staff', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_REPORT), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const to = isYmd(req.query.to) ? String(req.query.to) : new Date().toISOString().slice(0, 10);
    const from = isYmd(req.query.from) ? String(req.query.from) : dayBefore(to, 13);
    const grade = req.query.grade === undefined || req.query.grade === '' ? null : Number(req.query.grade);
    const section = String(req.query.section || '').trim().slice(0, 20);
    const search = String(req.query.search || '').trim().slice(0, 80);
    const includeResolved = String(req.query.includeResolved || '') === 'true';
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 25));
    if (grade != null && !Number.isFinite(grade)) {
      return res.status(400).json({ error: 'Grade must be a number.' });
    }

    let allowedStudentIds = null;
    if (grade != null || section || search) {
      const studentFilter = { schoolId };
      if (grade != null) studentFilter.grade = grade;
      if (section) studentFilter.section = section;
      if (search) {
        const regex = new RegExp(escapeRegex(search), 'i');
        studentFilter.$or = [
          { studentId: regex },
          { firstName: regex },
          { lastName: regex }
        ];
      }
      const matching = await Student.find(studentFilter).select('studentId').lean();
      allowedStudentIds = matching.map(student => student.studentId);
      if (!allowedStudentIds.length) {
        return res.json({
          alerts: [],
          summary: {
            total: 0, awaiting: 0, acknowledged: 0, explained: 0,
            responseRate: null, delivery: { pending: 0, sent: 0, failed: 0 }
          },
          pagination: { page, limit, total: 0, pages: 0 },
          window: { from, to }
        });
      }
    }

    const baseFilter = { schoolId, date: { $gte: from, $lte: to } };
    if (!includeResolved) baseFilter.resolvedAt = null;
    if (allowedStudentIds) baseFilter.studentId = { $in: allowedStudentIds };

    const status = String(req.query.status || 'all');
    const delivery = String(req.query.delivery || '');
    const listFilter = { ...baseFilter };
    if (status === 'awaiting') listFilter.acknowledged = false;
    else if (status === 'acknowledged') listFilter.acknowledged = true;
    else if (status === 'explained') {
      listFilter.acknowledged = true;
      listFilter.parentReason = { $ne: '' };
    }
    if (delivery === 'sent') {
      listFilter.$or = [
        { notificationStatus: 'sent' },
        { notificationStatus: { $exists: false }, notifiedAt: { $ne: null } }
      ];
    } else if (delivery === 'failed') {
      listFilter.notificationStatus = 'failed';
    } else if (delivery === 'pending') {
      listFilter.$or = [
        { notificationStatus: 'pending' },
        { notificationStatus: { $exists: false }, notifiedAt: null }
      ];
    }

    const [total, awaiting, acknowledged, explained, sent, failed, pending, notices] = await Promise.all([
      AttendanceNotice.countDocuments(listFilter),
      AttendanceNotice.countDocuments({ ...baseFilter, acknowledged: false }),
      AttendanceNotice.countDocuments({ ...baseFilter, acknowledged: true }),
      AttendanceNotice.countDocuments({ ...baseFilter, acknowledged: true, parentReason: { $ne: '' } }),
      AttendanceNotice.countDocuments({
        ...baseFilter,
        $or: [
          { notificationStatus: 'sent' },
          { notificationStatus: { $exists: false }, notifiedAt: { $ne: null } }
        ]
      }),
      AttendanceNotice.countDocuments({ ...baseFilter, notificationStatus: 'failed' }),
      AttendanceNotice.countDocuments({
        ...baseFilter,
        $or: [
          { notificationStatus: 'pending' },
          { notificationStatus: { $exists: false }, notifiedAt: null }
        ]
      }),
      AttendanceNotice.find(listFilter).sort({ date: -1, acknowledged: 1 })
        .skip((page - 1) * limit).limit(limit).lean()
    ]);

    const ids = [...new Set(notices.map(n => n.studentId).filter(Boolean))];
    const students = ids.length
      ? await Student.find({ schoolId, studentId: { $in: ids } })
        .select('studentId firstName lastName grade section').lean()
      : [];
    const sMap = new Map(students.map(student => [student.studentId, student]));

    // Attach the register row so the detail panel can show the original reason,
    // classification and audit trail without a second round trip per alert.
    const pairs = notices.map(n => ({ studentId: n.studentId, date: n.date }));
    const attendanceRows = pairs.length
      ? await Attendance.find({ schoolId, $or: pairs }).lean()
      : [];
    const attendanceMap = new Map(attendanceRows.map(row => [`${row.studentId}|${row.date}`, row]));

    const alerts = notices.map(n => {
      const student = sMap.get(n.studentId);
      const attendance = attendanceMap.get(`${n.studentId}|${n.date}`);
      const notification = attendanceNoticeState(n);
      const followUps = (n.followUps || []).map(note => ({
        note: note.note,
        byName: note.byName,
        byType: note.byType,
        at: note.at
      }));
      return {
        _id: n._id,
        studentId: n.studentId,
        studentName: student ? `${student.firstName} ${student.lastName}` : n.studentId,
        grade: student ? student.grade : null,
        section: student ? student.section : '',
        date: n.date,
        status: n.status,
        reason: n.reason || '',
        recordedByName: n.recordedByName || '',
        acknowledged: !!n.acknowledged,
        acknowledgedBy: n.acknowledgedBy || '',
        acknowledgedAt: n.acknowledgedAt || null,
        parentReason: n.parentReason || '',
        response: !n.acknowledged ? 'none' : (n.parentReason ? 'explained' : 'acknowledged'),
        notification,
        notificationAttempts: n.notificationAttempts || 0,
        followUps,
        resolvedAt: n.resolvedAt || null,
        lastUpdated: [n.updatedAt, n.acknowledgedAt, attendance?.updatedAt, attendance?.createdAt]
          .filter(Boolean)
          .sort((a, b) => new Date(b) - new Date(a))[0] || n.createdAt || null,
        attendance: attendance ? {
          status: attendance.status,
          reason: attendance.reason || '',
          classification: attendance.attendanceClassification || '',
          explanationStatus: attendance.absenceExplanationStatus || '',
          recordedByType: attendance.recordedByType || '',
          updatedAt: attendance.updatedAt || attendance.createdAt,
          statusHistory: (attendance.statusHistory || []).slice(-8)
        } : null
      };
    });

    res.json({
      alerts,
      summary: {
        total: awaiting + acknowledged,
        awaiting,
        acknowledged,
        explained,
        responseRate: (awaiting + acknowledged) ? Math.round((acknowledged / (awaiting + acknowledged)) * 1000) / 10 : null,
        delivery: { pending, sent, failed }
      },
      pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      window: { from, to }
    });
  } catch (err) {
    console.error('[absence] attendance alert staff:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Administrative follow-up is append-only. It records that the office acted on
// a family reply without rewriting the reply itself.
router.post('/attendance-alerts/:id/followup', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_REPORT), async (req, res) => {
  try {
    const note = String(req.body.note || '').trim().slice(0, 1000);
    if (!note) return res.status(400).json({ error: 'Write a short follow-up note first.' });
    const notice = await AttendanceNotice.findOne({
      _id: req.params.id, schoolId: req.session.school_id
    });
    if (!notice) return res.status(404).json({ error: 'Alert not found.' });
    const admin = await Admin.findById(req.session.admin_id).select('fullName username').lean();
    const entry = {
      note,
      byType: req.session.liveRole || req.session.role,
      byId: String(req.session.admin_id),
      byName: admin?.fullName || admin?.username || '',
      at: new Date()
    };
    if (!Array.isArray(notice.followUps)) notice.followUps = [];
    notice.followUps.push(entry);
    notice.updatedAt = new Date();
    await notice.save();
    await logAudit({
      schoolId: req.session.school_id, actorType: req.session.role, actorId: req.session.admin_id,
      action: 'attendance_followup', targetType: 'attendanceNotice', targetId: String(notice._id),
      details: { studentId: notice.studentId, date: notice.date, note }
    });
    res.json({ followUp: entry });
  } catch (err) {
    console.error('[absence] attendance followup:', err);
    res.status(500).json({ error: 'Could not save the follow-up note.' });
  }
});

// Explicit retry, separate from saving the register, so a normal re-save cannot
// silently fan out a second notification.
router.post('/attendance-alerts/:id/retry', requireAcademic, requirePermission(PERMISSIONS.ATTENDANCE_REPORT), async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const notice = await AttendanceNotice.findOne({ _id: req.params.id, schoolId });
    if (!notice) return res.status(404).json({ error: 'Alert not found.' });
    if (notice.resolvedAt) {
      return res.status(409).json({ error: 'This alert was resolved by an attendance correction, so there is nothing to resend.' });
    }
    const student = await Student.findOne({ schoolId, studentId: notice.studentId })
      .select('firstName lastName').lean();
    const parents = await Parent.find({ schoolId, studentIds: notice.studentId })
      .select('username email').lean();
    const channels = new Set();
    const verb = notice.status === 'late' ? 'late for school' : 'absent';
    const detail = `${notice.date}${notice.reason ? ` — ${notice.reason}` : ''}`;
    for (const parent of parents) {
      const result = await notifyUser({
        schoolId,
        userType: 'parent',
        userId: parent.username,
        email: parent.email,
        category: 'absence',
        type: 'warning',
        title: `${student?.firstName || notice.studentId} was marked ${notice.status}`,
        content: `${student?.firstName || ''} ${student?.lastName || ''} was marked ${verb} on ${detail}. Please acknowledge this and add a reason if you have one.`.trim(),
        link: '/parent/absence'
      });
      if (result.inApp) channels.add('inApp');
      if (result.email) channels.add('email');
    }
    const now = new Date();
    notice.notificationAttempts = (notice.notificationAttempts || 0) + 1;
    notice.notificationChannels = [...channels];
    notice.notificationStatus = channels.size ? 'sent' : 'failed';
    notice.notificationDetail = channels.size
      ? 'Queued to the family\'s enabled channels.'
      : parents.length
        ? 'No deliverable channel: the family has notifications switched off.'
        : 'No parent account is linked to this student.';
    notice.lastNotifiedAt = now;
    if (channels.size) notice.notifiedAt = now;
    notice.updatedAt = now;
    await notice.save();
    await logAudit({
      schoolId, actorType: req.session.role, actorId: req.session.admin_id,
      action: 'attendance_notification_retry', targetType: 'attendanceNotice', targetId: String(notice._id),
      details: {
        studentId: notice.studentId, date: notice.date, status: notice.status,
        recipients: parents.length, channels: [...channels], delivery: notice.notificationStatus
      }
    });
    res.json({ notification: attendanceNoticeState(notice) });
  } catch (err) {
    console.error('[absence] attendance retry:', err);
    res.status(500).json({ error: 'Could not retry the notification.' });
  }
});

router.post('/attendance-alerts/:id/acknowledge', requireParent, async (req, res) => {
  try {
    const notice = await AttendanceNotice.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!notice) return res.status(404).json({ error: 'Alert not found.' });
    if (!(req.parent.studentIds || []).includes(notice.studentId)) {
      return res.status(403).json({ error: 'Forbidden.' });
    }
    if (notice.resolvedAt) {
      return res.status(409).json({ error: 'This alert was resolved by a corrected attendance record.' });
    }
    const reason = String(req.body.reason || '').trim().slice(0, 500);
    notice.acknowledged = true;
    notice.acknowledgedBy = req.parent.username;
    notice.acknowledgedAt = new Date();
    if (reason) notice.parentReason = reason;
    await notice.save();

    await logAudit({
      schoolId: req.session.school_id, actorType: 'parent', actorId: req.parent.username,
      action: 'attendance_acknowledged', targetType: 'attendanceNotice', targetId: String(notice._id),
      details: { studentId: notice.studentId, date: notice.date, status: notice.status, reason }
    });
    res.json({ notice });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// A sick card that is too large or the wrong type fails inside multer, before the
  // route handler and its try/catch, so it needs its own translation.
router.use((err, req, res, next) => {
  const uploadError = describeUploadError(err, PHOTO_MB);
  if (!uploadError) return next(err);
  res.status(err.code === 'LIMIT_FILE_SIZE' ? 413 : 400).json({ error: uploadError });
});

module.exports = router;
