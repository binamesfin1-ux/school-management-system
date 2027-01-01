// ---------------------------------------------------------------------------
// BnexusAI action + navigation layer.
//
// The read tools in bnexusTools.js answer questions. This module lets the same
// assistant *do* what the signed-in user could already do by hand, using the
// same permission matrix, school isolation, ownership rules and domain services
// as the normal screens:
//
//   * every tool re-derives the actor from the verified ctx (never the message),
//   * every write is confirmation-gated by the engine (first pass previews, the
//     confirmed pass re-validates and commits),
//   * every committed action is audited with its real target,
//   * navigation is a whitelisted page key resolved to a role-appropriate route,
//     never an arbitrary URL from the model.
//
// Nothing here invents a new permission. If a role cannot do it in the UI, the
// matching tool refuses it here too.
// ---------------------------------------------------------------------------

const mongoose = require('mongoose');
const {
  Student, Admin, Parent, Subject, Mark, Attendance, AttendanceNotice,
  TeacherAssignment, Assignment, AssignmentSubmission, AbsenceRequest,
  Registration, SchoolEvent
} = require('../models');
const { ctxCan, PERMISSIONS } = require('./bnexusContext');
const { validateEmail, validatePhone } = require('../utils/validation');
const {
  REASON_CATEGORIES, reasonCategoryMeta, requestTypeOf,
  applyApprovedLeave, applyApprovedExplanation
} = require('./absenceAttendance');
const { notifyUser } = require('./notify');
const { loadPreviousMarks, publishMarkChanges } = require('./markNotifications');
const subjectCenter = require('./subjectCenter');
const reportCard = require('./reportCard');
const eventService = require('./events');
const timetableCenter = require('./timetableCenter');

const LEVEL = 2;
const MAX_REASON = 2000;
const MAX_TEXT = 20000;
const MAX_TITLE = 200;
const MAX_DAYS = 366;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const ABSENCE_EXPLANATION = 'absence_explanation';
const LEAVE_PERMISSION = 'leave_permission';
const STAFF_LEAVE = 'staff_leave';
const REASON_VALUES = REASON_CATEGORIES.map((category) => category.value);
const TEACHER_STATUSES = new Set(['present', 'absent', 'late', 'excused']);
const SEX_VALUES = new Set(['M', 'F']);
const DIET_VALUES = new Set(['regular', 'vegetarian', 'vegan', 'halal', 'no-beef', 'no-pork', 'gluten-free', 'diabetic', 'other']);
const VALID_STREAMS = ['Social Science', 'Natural Science'];
const PLACEMENT_FIELDS = ['grade', 'section', 'stream'];
const RECORD_FIELDS = [
  'firstName', 'lastName', 'email', 'phone', 'sex', 'age', 'faydaId',
  'allergies', 'diet', 'dietNote', 'address', 'emergencyContacts', 'medicalInfo'
];

// ---- result helpers ---------------------------------------------------------

function denied(ctx, tool, detail) {
  return {
    ok: false,
    reason: 'denied',
    tool,
    direct: true,
    summary: 'Request denied by the permission layer.',
    blocks: [{
      type: 'denied',
      title: 'This is outside your access',
      body: detail || `As a ${ctx.roleLabel}, you don't have permission to run that operation. I can help you with what EduProject already allows your role to access.`
    }]
  };
}

function invalid(tool, message) {
  return {
    ok: false,
    reason: 'invalid',
    tool,
    direct: true,
    summary: message,
    blocks: [{ type: 'insight', tone: 'warning', title: 'Not completed', lines: [message] }]
  };
}

function notFound(tool, message) {
  return {
    ok: false,
    reason: 'not_found',
    tool,
    direct: true,
    summary: message,
    blocks: [{ type: 'insight', tone: 'info', title: 'Nothing matched', lines: [message] }]
  };
}

function confirmation(tool, { summary, affected = 0, blocks = [], preview = [], audit = null }) {
  return {
    ok: true,
    tool,
    level: LEVEL,
    affected,
    requiresConfirmation: true,
    summary,
    blocks,
    preview,
    audit
  };
}

function completed(tool, { summary, affected = 0, blocks = [], audit = null, extra = {} }) {
  return {
    ok: true,
    tool,
    level: LEVEL,
    affected,
    summary,
    blocks,
    direct: true,
    audit,
    ...extra
  };
}

function auditMeta(action, targetType, targetId, details = {}) {
  return { action, targetType, targetId: String(targetId || ''), details };
}

// ---- small shared helpers ---------------------------------------------------

function todayStr() {
  const d = new Date();
  const month = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${month}-${day}`;
}

function isDate(value) {
  const text = String(value || '');
  if (!DATE_RE.test(text)) return false;
  const d = new Date(`${text}T00:00:00Z`);
  // A rolled-over date (2026-02-31 -> 2026-03-03) must not be accepted.
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === text;
}

// The daily register and marks grid scope a homeroom teacher by the classes
// they actually own, not only the single homeroom pair on the admin record.
async function homeroomClasses(ctx) {
  const classes = new Set();
  if (ctx.homeroomGrade != null && ctx.homeroomSection) {
    classes.add(`${Number(ctx.homeroomGrade)}|${ctx.homeroomSection}`);
  }
  if (ctx.identity && ctx.identity.id) {
    const assigns = await TeacherAssignment.find({
      schoolId: ctx.schoolId,
      adminId: ctx.identity.id,
      assignmentType: 'homeroom'
    }).select('gradeLevel section').lean();
    for (const a of assigns) {
      if (a.gradeLevel != null) classes.add(`${Number(a.gradeLevel)}|${a.section || ''}`);
    }
  }
  return [...classes];
}

async function subjectAssignmentIds(ctx) {
  if (!ctx.identity || !ctx.identity.id) return [];
  const assigns = await TeacherAssignment.find({
    schoolId: ctx.schoolId,
    adminId: ctx.identity.id,
    assignmentType: 'subject'
  }).select('subjectId').lean();
  return assigns.map((a) => String(a.subjectId)).filter(Boolean);
}

function classKeyOf(grade, section) {
  return `${Number(grade)}|${section || ''}`;
}

function dayRange(from, to) {
  const out = [];
  let d = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (d <= end && out.length < MAX_DAYS) {
    out.push(d.toISOString().slice(0, 10));
    d = new Date(d.getTime() + 86400000);
  }
  return out;
}

function parseDateRange(fromDate, toDate) {
  if (!isDate(fromDate) || !isDate(toDate)) return null;
  if (toDate < fromDate) return null;
  const dates = dayRange(fromDate, toDate);
  if (!dates.length || dates.length > MAX_DAYS) return null;
  return { from: fromDate, to: toDate, dates };
}

function text(value, max = 500) {
  return String(value == null ? '' : value).trim().slice(0, max);
}

function escapeRe(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function findStudent(ctx, args = {}) {
  if (args.studentId) {
    return Student.findOne({ schoolId: ctx.schoolId, studentId: String(args.studentId).trim() });
  }
  const q = text(args.q || args.studentName, 80);
  if (!q) return null;
  const term = q.toLowerCase();
  return Student.findOne({
    schoolId: ctx.schoolId,
    $or: [
      { studentId: { $regex: new RegExp(`^${escapeRe(term)}$`, 'i') } },
      { firstName: { $regex: new RegExp(escapeRe(term.split(/\s+/)[0] || ''), 'i') } },
      { lastName: { $regex: new RegExp(escapeRe(term.split(/\s+/).slice(-1)[0] || ''), 'i') } }
    ]
  });
}

async function findSubject(ctx, args, student) {
  if (args.subjectId && mongoose.isValidObjectId(args.subjectId)) {
    return Subject.findOne({ _id: args.subjectId, schoolId: ctx.schoolId });
  }
  const name = text(args.subjectName || args.subject, 120);
  if (!name) return null;
  return Subject.findOne({
    schoolId: ctx.schoolId,
    name: { $regex: new RegExp(`^${escapeRe(name)}$`, 'i') },
    ...(student ? { gradeLevel: student.grade } : {})
  });
}

function isOwnAssignment(assignment, ctx) {
  if (!assignment) return false;
  if (ctx.isDirector || ctx.isAcademic) return true;
  return String(assignment.assignedById || '') === String(ctx.identity.id);
}

// ---------------------------------------------------------------------------
// Navigation (read-only, no confirmation)
// ---------------------------------------------------------------------------

const ALL_STAFF = ['homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'];

// Logical page -> role -> real route in App.jsx. A role absent from `href` may
// not navigate there, so the assistant can never send someone to a screen their
// workspace does not own.
const NAV_PAGES = {
  dashboard: {
    label: 'Dashboard',
    roles: ['student', 'cafeteria_manager', ...ALL_STAFF],
    href: {
      student: '/student/dashboard',
      cafeteria_manager: '/cafeteria/meal-station',
      homeroom_teacher: '/teacher/dashboard',
      subject_teacher: '/teacher/dashboard',
      academics: '/academics/dashboard',
      registrar: '/registrar/dashboard',
      admin: '/admin/dashboard',
      director: '/admin/dashboard'
    }
  },
  profile: {
    label: 'Profile',
    roles: ['student', 'cafeteria_manager', ...ALL_STAFF],
    href: {
      student: '/student/profile',
      cafeteria_manager: '/cafeteria/profile',
      homeroom_teacher: '/teacher/profile',
      subject_teacher: '/teacher/profile',
      academics: '/academics/profile',
      registrar: '/registrar/profile',
      admin: '/admin/profile',
      director: '/admin/profile'
    }
  },
  notifications: {
    label: 'Notifications',
    roles: ['student', 'cafeteria_manager', ...ALL_STAFF],
    href: {
      student: '/student/notifications',
      cafeteria_manager: '/cafeteria/notifications',
      homeroom_teacher: '/teacher/notifications',
      subject_teacher: '/teacher/notifications',
      academics: '/academics/notifications',
      registrar: '/registrar/notifications',
      admin: '/admin/notifications',
      director: '/admin/notifications'
    }
  },
  marks: {
    label: 'Marks & results',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/report-card',
      homeroom_teacher: '/teacher/marks-entry',
      subject_teacher: '/teacher/marks-entry',
      academics: '/academics/marks-entry',
      admin: '/admin/marks-entry',
      director: '/admin/marks-entry'
    }
  },
  attendance: {
    label: 'Attendance',
    roles: ['student', 'homeroom_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/attendance',
      homeroom_teacher: '/teacher/attendance',
      academics: '/academics/attendance',
      admin: '/admin/attendance',
      director: '/admin/attendance'
    }
  },
  timetable: {
    label: 'Timetable',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/timetable',
      homeroom_teacher: '/teacher/my-schedule',
      subject_teacher: '/teacher/my-schedule',
      academics: '/academics/timetable',
      admin: '/admin/timetable',
      director: '/admin/timetable'
    }
  },
  assignments: {
    label: 'Assignments',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'admin', 'director'],
    href: {
      student: '/student/assignments',
      homeroom_teacher: '/teacher/assignments',
      subject_teacher: '/teacher/assignments',
      admin: '/admin/assignments',
      director: '/admin/assignments'
    }
  },
  report_cards: {
    label: 'Report cards',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/report-card',
      homeroom_teacher: '/teacher/report-cards',
      subject_teacher: '/teacher/report-cards',
      academics: '/academics/report-cards',
      admin: '/admin/report-cards',
      director: '/admin/report-cards'
    }
  },
  exams: {
    label: 'Exams',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/exams',
      homeroom_teacher: '/teacher/exams',
      subject_teacher: '/teacher/exams',
      academics: '/academics/exams',
      admin: '/admin/exams',
      director: '/admin/exams'
    }
  },
  students: {
    label: 'Students',
    roles: ['registrar', 'academics', 'admin', 'director'],
    href: {
      registrar: '/registrar/students',
      academics: '/academics/students',
      admin: '/admin/students',
      director: '/admin/students'
    }
  },
  admissions: {
    label: 'Admissions',
    roles: ['registrar'],
    href: { registrar: '/registrar/admissions' }
  },
  transfers: {
    label: 'Transfers',
    roles: ['registrar', 'admin', 'director'],
    href: {
      registrar: '/registrar/transfers',
      admin: '/admin/transfers',
      director: '/admin/transfers'
    }
  },
  leave: {
    label: 'Leave & absence',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'],
    href: {
      student: '/student/leave',
      homeroom_teacher: '/teacher/absence',
      subject_teacher: '/teacher/absence',
      academics: '/academics/absence',
      registrar: '/registrar/absence',
      admin: '/admin/absence',
      director: '/admin/absence'
    }
  },
  events: {
    label: 'School events',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/calendar',
      homeroom_teacher: '/teacher/events',
      subject_teacher: '/teacher/events',
      academics: '/admin/events',
      admin: '/admin/events',
      director: '/admin/events'
    }
  },
  subjects: {
    label: 'Subjects & curriculum',
    roles: ['academics', 'admin', 'director'],
    href: {
      academics: '/academics/subjects',
      admin: '/admin/subjects',
      director: '/admin/subjects'
    }
  },
  staff: {
    label: 'Staff directory',
    roles: ['academics', 'admin', 'director'],
    href: {
      academics: '/academics/teachers',
      admin: '/admin/teachers',
      director: '/admin/teachers'
    }
  },
  analytics: {
    label: 'Analytics & reports',
    roles: ['academics', 'admin', 'director'],
    href: {
      academics: '/academics/analytics',
      admin: '/admin/analytics-report',
      director: '/admin/analytics-report'
    }
  },
  export: {
    label: 'Export center',
    roles: ['admin', 'director'],
    href: { admin: '/admin/export', director: '/admin/export' }
  },
  ai_tools: {
    label: 'AI tools',
    roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'],
    href: {
      student: '/student/tutor',
      homeroom_teacher: '/teacher/ai-tools',
      subject_teacher: '/teacher/ai-tools',
      academics: '/academics/ai-tools',
      admin: '/admin/ai-tools',
      director: '/admin/ai-tools'
    }
  }
};

const NAV_ALIASES = {
  home: 'dashboard', overview: 'dashboard',
  me: 'profile', account: 'profile',
  notifications_page: 'notifications', alerts: 'notifications', inbox: 'notifications', bell: 'notifications',
  grades: 'marks', results: 'marks', scores: 'marks', marks_entry: 'marks',
  register: 'attendance', register_page: 'attendance',
  schedule: 'timetable', lessons: 'timetable', class_schedule: 'timetable',
  homework: 'assignments', work: 'assignments',
  reports: 'report_cards', report_card: 'report_cards', cards: 'report_cards',
  examinations: 'exams', examination: 'exams',
  people: 'students', learners: 'students', roster: 'students',
  applications: 'admissions', application: 'admissions',
  transfer: 'transfers',
  absence: 'leave', absences: 'leave', leave_requests: 'leave',
  calendar: 'events', event: 'events',
  curriculum: 'subjects', subject: 'subjects',
  teachers: 'staff', directory: 'staff',
  reports_analytics: 'analytics', performance: 'analytics',
  export_center: 'export',
  ai: 'ai_tools', tutor: 'ai_tools'
};

function normalizePage(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

async function navigate(ctx, args = {}) {
  const tool = 'navigate';
  const requested = normalizePage(args.page || args.target || args.destination);
  if (!requested) {
    const options = Object.entries(NAV_PAGES)
      .filter(([, page]) => page.roles.includes(ctx.role))
      .map(([key, page]) => `${key} (${page.label})`);
    return invalid(tool, `Tell me which page to open. Available to you: ${options.join(', ')}.`);
  }
  const key = NAV_PAGES[requested] ? requested : NAV_ALIASES[requested];
  const page = key ? NAV_PAGES[key] : null;
  if (!page) {
    return invalid(tool, `I don't know a page called "${text(args.page || args.target, 40)}". Ask for a known area such as dashboard, marks, attendance, timetable, assignments, leave or report cards.`);
  }
  const href = page.href[ctx.role];
  if (!page.roles.includes(ctx.role) || !href) {
    return denied(ctx, tool, `The ${page.label} page is not part of a ${ctx.roleLabel}'s workspace.`);
  }
  return {
    ok: true,
    tool,
    level: 1,
    affected: 0,
    direct: true,
    summary: `Opening ${page.label}.`,
    navigate: { path: href, label: page.label },
    blocks: [{
      type: 'action',
      title: `Open ${page.label}`,
      body: 'This is the same page your role can already open from the menu.',
      actions: [{ kind: 'link', label: `Open ${page.label}`, href }]
    }]
  };
}

// ---------------------------------------------------------------------------
// Student / staff leave requests
// ---------------------------------------------------------------------------

function approverRolesFor(role, isStudentRequest) {
  if (isStudentRequest) return ['homeroom_teacher', 'academics'];
  if (role === 'director' || role === 'admin') return ['academics'];
  if (role === 'academics') return ['admin'];
  return ['academics', 'admin'];
}

function legacyTypeFor(requestType, reasonCategory) {
  if (requestType === LEAVE_PERMISSION || requestType === STAFF_LEAVE) return 'leave';
  return reasonCategory === 'sick_medical' ? 'sick_card' : 'reason';
}

async function findOverlappingLeave({ schoolId, studentId, requestType, from, to }) {
  const dates = dayRange(from, to);
  const rows = await AbsenceRequest.find({
    schoolId,
    studentId,
    status: { $in: ['pending', 'pending_approval', 'approved'] },
    $or: [
      { fromDate: { $lte: to }, toDate: { $gte: from } },
      { dates: { $in: dates } }
    ]
  }).select('_id requestType type status fromDate toDate').lean();
  return rows.find((row) => requestTypeOf(row) === requestType) || null;
}

async function requestLeave(ctx, args = {}, options = {}) {
  const tool = 'request_leave';
  const isStudent = ctx.portal === 'student';
  // The deterministic router can reach this tool directly, so enforce the same
  // boundary the capability registry advertises: only staff whose workspace
  // actually carries a leave/absence page may submit staff leave. Cafeteria, for
  // example, has no leave page and must not gain one through chat.
  if (!isStudent && !['homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'admin', 'director'].includes(ctx.role)) {
    return denied(ctx, tool, 'Leave requests are not part of your workspace.');
  }
  const range = parseDateRange(text(args.fromDate || args.date, 10), text(args.toDate || args.fromDate || args.date, 10));
  if (!range) return invalid(tool, 'Choose a valid date range (YYYY-MM-DD) of at most 366 days.');

  const today = todayStr();
  let requestType = isStudent
    ? text(args.requestType || args.type, 40).toLowerCase()
    : STAFF_LEAVE;
  if (isStudent && !requestType) {
    // An omitted type is inferred from the dates, exactly like the router and
    // the Leave screen: a past range is an explanation, today/future is leave.
    requestType = range.from >= today ? LEAVE_PERMISSION : ABSENCE_EXPLANATION;
  }
  if (isStudent && ![ABSENCE_EXPLANATION, LEAVE_PERMISSION].includes(requestType)) {
    return invalid(tool, 'Choose an absence explanation (past dates) or a leave permission (future dates).');
  }

  const reason = text(args.reason, MAX_REASON);
  if (!reason) return invalid(tool, 'Add the reason for this request.');
  if (requestType === ABSENCE_EXPLANATION && range.to > today) {
    return invalid(tool, 'An absence explanation can only cover dates that have already happened.');
  }
  if (requestType === LEAVE_PERMISSION && range.from < today) {
    return invalid(tool, 'Leave permission must start today or later.');
  }

  let reasonCategory = '';
  if (isStudent) {
    reasonCategory = text(args.reasonCategory || args.category, 40).toLowerCase();
    if (!reasonCategory) return invalid(tool, 'Choose a reason category: ' + REASON_VALUES.join(', ') + '.');
    if (!REASON_VALUES.includes(reasonCategory)) return invalid(tool, 'Choose a valid reason category: ' + REASON_VALUES.join(', ') + '.');
  }

  if (isStudent) {
    const duplicate = await findOverlappingLeave({
      schoolId: ctx.schoolId,
      studentId: ctx.student.studentId,
      requestType,
      from: range.from,
      to: range.to
    });
    if (duplicate) {
      return invalid(tool, duplicate.status === 'approved'
        ? 'Those dates are already covered by an approved request.'
        : 'You already have a pending request that overlaps those dates.');
    }
  }

  const summary = isStudent
    ? `${requestType === LEAVE_PERMISSION ? 'Leave permission' : 'Absence explanation'} for ${ctx.student.firstName} ${ctx.student.lastName}, ${range.from} to ${range.to} (${range.dates.length} day(s)).`
    : `Staff leave request, ${range.from} to ${range.to} (${range.dates.length} day(s)).`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: range.dates.length,
      blocks: [{
        type: 'insight',
        title: 'Leave request prepared',
        tone: 'info',
        lines: [
          summary,
          reason ? `Reason: ${reason}` : '',
          isStudent ? `Category: ${(reasonCategoryMeta(reasonCategory) || { label: reasonCategory }).label}` : 'Routed to the academic office and director.',
          'Nothing is submitted until you confirm.'
        ].filter(Boolean)
      }],
      audit: auditMeta('leave_request', 'absenceRequest', '', { from: range.from, to: range.to, requestType })
    });
  }

  const payload = isStudent
    ? {
      schoolId: ctx.schoolId,
      studentId: ctx.student.studentId,
      dates: range.dates,
      fromDate: range.from,
      toDate: range.to,
      type: legacyTypeFor(requestType, reasonCategory),
      requestType,
      reasonCategory,
      reason,
      requestedBy: 'student',
      requestedById: ctx.student.studentId,
      requestedByName: `${ctx.student.firstName || ''} ${ctx.student.lastName || ''}`.trim(),
      approverRoles: approverRolesFor('student', true),
      status: 'pending_approval'
    }
    : {
      schoolId: ctx.schoolId,
      studentId: '',
      dates: range.dates,
      fromDate: range.from,
      toDate: range.to,
      type: 'leave',
      requestType: STAFF_LEAVE,
      reason,
      requestedBy: ctx.role,
      requestedById: String(ctx.identity.id),
      requestedByName: ctx.identity.name || '',
      staffRequesterId: String(ctx.identity.id),
      approverRoles: approverRolesFor(ctx.role, false),
      status: 'pending_approval'
    };

  const request = await AbsenceRequest.create(payload);
  return completed(tool, {
    summary: `${summary} Submitted for review.`,
    affected: range.dates.length,
    blocks: [{
      type: 'insight',
      tone: 'success',
      title: 'Request submitted',
      lines: [
        `${summary}`,
        'Status: waiting for review.',
        isStudent ? 'Your homeroom teacher and the academic office can decide it.' : 'The academic office and director can decide it.'
      ]
    }],
    audit: auditMeta('leave_request', 'absenceRequest', request._id, {
      from: range.from, to: range.to, requestType, approverRoles: request.approverRoles
    }),
    extra: { created: { requestId: String(request._id) } }
  });
}

async function decideLeave(ctx, args = {}, options = {}) {
  const tool = 'decide_leave';
  if (ctx.portal !== 'admin') return denied(ctx, tool, 'Only staff accounts can decide leave requests.');
  const id = text(args.requestId || args.id, 40);
  if (!mongoose.isValidObjectId(id)) return invalid(tool, 'Choose a pending leave request first.');
  const decision = text(args.decision, 20).toLowerCase();
  if (!['approve', 'reject'].includes(decision)) return invalid(tool, 'The decision must be approve or reject.');

  const request = await AbsenceRequest.findOne({ _id: id, schoolId: ctx.schoolId });
  if (!request) return notFound(tool, 'That leave request was not found in your school.');
  if (request.status !== 'pending_approval') {
    return invalid(tool, `Only pending requests can be decided. This one is ${request.status}.`);
  }
  if (request.staffRequesterId && request.staffRequesterId === String(ctx.identity.id)) {
    return denied(ctx, tool, 'You cannot decide your own leave request.');
  }
  if (!(request.approverRoles || []).includes(ctx.role)) {
    const who = (request.approverRoles || []).map((role) => ({
      academics: 'the academic office',
      admin: 'the director',
      homeroom_teacher: "the student's homeroom teacher"
    }[role] || role)).join(' and ');
    return denied(ctx, tool, `This request can only be decided by ${who}. Your account can view it but not decide it.`);
  }
  if (ctx.role === 'homeroom_teacher' && request.studentId) {
    const student = await Student.findOne({ schoolId: ctx.schoolId, studentId: request.studentId }).select('grade section').lean();
    if (!student) return notFound(tool, 'The student on this request was not found.');
    const teaches = await TeacherAssignment.findOne({
      schoolId: ctx.schoolId,
      adminId: ctx.identity.id,
      assignmentType: 'homeroom',
      gradeLevel: student.grade,
      section: student.section
    }).lean();
    if (!teaches) return denied(ctx, tool, "You can only decide leave for a class you actually teach as its homeroom teacher.");
  }

  const remarks = text(args.remarks || args.reason, MAX_REASON);
  const requestType = requestTypeOf(request);
  const label = requestType === LEAVE_PERMISSION ? 'Leave permission' : requestType === STAFF_LEAVE ? 'Staff leave' : 'Absence explanation';
  const summary = `${decision === 'approve' ? 'Approve' : 'Reject'} the ${label.toLowerCase()} from ${request.fromDate} to ${request.toDate}${request.studentId ? ` for ${request.studentId}` : ''}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Decision prepared',
        tone: decision === 'approve' ? 'info' : 'warning',
        lines: [
          summary,
          remarks ? `Remarks: ${remarks}` : '',
          decision === 'approve' && request.studentId && requestType === LEAVE_PERMISSION
            ? 'Approving will mark applicable school days as granted leave.'
            : decision === 'approve' && request.studentId
              ? 'Approving keeps the absence and records the approved explanation beside it.'
              : 'The attendance record will not be changed.',
          'Nothing is recorded until you confirm.'
        ].filter(Boolean)
      }],
      audit: auditMeta(`absence_${decision}`, 'absenceRequest', request._id, { decision, requestType })
    });
  }

  const decidedAt = new Date();
  const update = {
    approved: decision === 'approve',
    approvedBy: String(ctx.identity.id),
    approvedByName: ctx.identity.name || '',
    approvedAt: decidedAt,
    reviewedBy: String(ctx.identity.id),
    reviewedAt: decidedAt,
    rejectionReason: decision === 'reject' ? remarks : '',
    staffRemarks: remarks,
    status: decision === 'approve' ? 'approved' : 'rejected'
  };
  const updated = await AbsenceRequest.findOneAndUpdate(
    { _id: request._id, schoolId: ctx.schoolId, status: 'pending_approval' },
    { $set: update },
    { returnDocument: 'after' }
  );
  if (!updated) return invalid(tool, 'This request was already decided. Refresh to see the outcome.');

  let attendance = null;
  let attendanceIssue = '';
  if (decision === 'approve' && updated.studentId) {
    try {
      attendance = requestType === LEAVE_PERMISSION
        ? await applyApprovedLeave({
          schoolId: ctx.schoolId,
          studentId: updated.studentId,
          request: updated,
          actorType: ctx.role,
          actorId: ctx.identity.id
        })
        : await applyApprovedExplanation({
          schoolId: ctx.schoolId,
          studentId: updated.studentId,
          request: updated,
          actorType: ctx.role,
          actorId: ctx.identity.id
        });
      updated.attendanceSummary = attendance;
      updated.attendanceReconciledAt = new Date();
      const conflicts = (attendance.conflicts || []).length;
      const missing = (attendance.missing || []).length;
      if (conflicts || missing) {
        attendanceIssue = `${conflicts} record(s) were preserved; ${missing} day(s) had no attendance row.`;
        updated.attendanceIssue = attendanceIssue;
      }
      await updated.save();
    } catch {
      updated.attendanceIssue = 'The decision was saved, but attendance could not be reconciled automatically.';
      await updated.save();
    }
  }

  return completed(tool, {
    summary: `${label} ${decision === 'approve' ? 'approved' : 'rejected'}.${attendanceIssue ? ' ' + attendanceIssue : ''}`,
    affected: 1,
    blocks: [{
      type: 'insight',
      tone: decision === 'approve' ? 'success' : 'warning',
      title: decision === 'approve' ? 'Request approved' : 'Request rejected',
      lines: [
        `${label} ${request.fromDate} → ${request.toDate} was ${decision === 'approve' ? 'approved' : 'rejected'}.`,
        attendanceIssue || (decision === 'approve' && updated.studentId ? 'Attendance was reconciled by the existing workflow.' : 'The attendance record was not changed.')
      ]
    }],
    audit: auditMeta(`absence_${decision}`, 'absenceRequest', updated._id, {
      decision,
      requestType,
      attendance: attendance ? { applied: attendance.appliedDates, conflicts: attendance.conflicts, missing: attendance.missing } : null
    }),
    extra: { requestId: String(updated._id) }
  });
}

// ---------------------------------------------------------------------------
// Attendance
// ---------------------------------------------------------------------------

async function recordAttendance(ctx, args = {}, options = {}) {
  const tool = 'record_attendance';
  if (!ctxCan(ctx, PERMISSIONS.ATTENDANCE_RECORD)) {
    return denied(ctx, tool, 'Only homeroom teachers can mark the daily register. Directors and the academic office have read-only attendance access.');
  }
  if (ctx.isDirector || ctx.role === 'admin') {
    return denied(ctx, tool, 'Directors have read-only access to attendance. Only homeroom teachers can mark it.');
  }
  if (!ctx.isHomeroomTeacher) {
    return denied(ctx, tool, 'Only homeroom teachers can mark attendance.');
  }

  const date = text(args.date, 10);
  if (!isDate(date)) return invalid(tool, 'Choose a valid attendance date (YYYY-MM-DD).');
  if (date > todayStr()) return invalid(tool, 'Attendance cannot be marked for a future date.');

  const status = text(args.status, 20).toLowerCase();
  if (!TEACHER_STATUSES.has(status)) {
    return invalid(tool, 'Choose a status: present, absent, late or excused.');
  }

  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');

  const classes = await homeroomClasses(ctx);
  if (!classes.length) {
    return denied(ctx, tool, 'No homeroom class is assigned to your account, so there is no register to mark.');
  }
  if (!classes.includes(classKeyOf(student.grade, student.section))) {
    return denied(ctx, tool, 'You can only mark attendance for your own homeroom class.');
  }

  const reason = text(args.reason, 300);
  const summary = `Mark ${student.firstName} ${student.lastName} (${student.studentId}) ${status} on ${date}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Attendance prepared',
        tone: 'info',
        lines: [summary, reason ? `Reason: ${reason}` : '', 'Nothing is saved until you confirm.'].filter(Boolean)
      }],
      audit: auditMeta('attendance_mark', 'attendance', `${student.studentId}:${date}`, { status, date })
    });
  }

  const previous = await Attendance.findOne({ schoolId: ctx.schoolId, studentId: student.studentId, date }).lean();
  const now = new Date();
  const set = {
    schoolId: ctx.schoolId,
    studentId: student.studentId,
    date,
    status,
    reason,
    recordedByType: ctx.role,
    recordedById: String(ctx.identity.id),
    updatedAt: now
  };
  const changed = !previous || previous.status !== status || String(previous.reason || '') !== reason;
  if (changed) {
    set.statusHistory = [
      ...(previous?.statusHistory || []),
      {
        status,
        previousStatus: previous?.status || '',
        action: previous ? 'correction' : 'submission',
        reason,
        changedByType: ctx.role,
        changedById: String(ctx.identity.id),
        changedAt: now
      }
    ];
  }
  await Attendance.findOneAndUpdate(
    { schoolId: ctx.schoolId, studentId: student.studentId, date },
    { $set: set },
    { upsert: true, returnDocument: 'after' }
  );

  // Keep the family-facing notice in step with the register, exactly like the
  // attendance screen: a present/excused correction resolves the alert, and an
  // absent/late mark raises one. Delivery is best-effort and never fails the
  // write.
  let noticeResult = '';
  try {
    const resolvedStatuses = new Set(['present', 'excused', 'granted_leave', 'approved_absence']);
    if (resolvedStatuses.has(status)) {
      await AttendanceNotice.updateOne(
        { schoolId: ctx.schoolId, studentId: student.studentId, date, resolvedAt: null },
        {
          $set: {
            resolvedAt: now,
            resolvedByType: ctx.role,
            resolvedById: String(ctx.identity.id),
            resolvedStatus: status,
            updatedAt: now
          }
        }
      );
    } else if (status === 'absent' || status === 'late') {
      const prior = await AttendanceNotice.findOne({ schoolId: ctx.schoolId, studentId: student.studentId, date }).lean();
      const sameStatus = prior && prior.status === status && !prior.resolvedAt;
      const notice = await AttendanceNotice.findOneAndUpdate(
        { schoolId: ctx.schoolId, studentId: student.studentId, date },
        {
          $set: {
            status,
            reason,
            recordedByType: ctx.role,
            recordedById: String(ctx.identity.id),
            recordedByName: ctx.identity.name || '',
            resolvedAt: null,
            resolvedByType: '',
            resolvedById: '',
            resolvedStatus: '',
            ...(sameStatus ? {} : { acknowledged: false, acknowledgedBy: '', acknowledgedAt: null, parentReason: '' }),
            updatedAt: now
          },
          $setOnInsert: { notificationStatus: 'pending', notificationChannels: [], notificationAttempts: 0 }
        },
        { returnDocument: 'after', upsert: true }
      );
      if (!sameStatus) {
        const parents = await Parent.find({ schoolId: ctx.schoolId, studentIds: student.studentId })
          .select('username email').lean();
        const channels = new Set();
        for (const p of parents) {
          const out = await notifyUser({
            schoolId: ctx.schoolId,
            userType: 'parent',
            userId: p.username,
            email: p.email,
            category: 'absence',
            type: 'warning',
            title: `${student.firstName} was marked ${status}`,
            content: `${student.firstName} ${student.lastName} was marked ${status === 'late' ? 'late for school' : 'absent'} on ${date}${reason ? ` — ${reason}` : ''}. Please acknowledge this and add a reason if you have one.`,
            link: '/parent/absence'
          });
          if (out.inApp) channels.add('inApp');
          if (out.email) channels.add('email');
        }
        notice.notificationAttempts = (notice.notificationAttempts || 0) + 1;
        notice.lastNotifiedAt = now;
        if (channels.size) {
          notice.notificationStatus = 'sent';
          notice.notificationChannels = [...channels];
          notice.notificationDetail = 'Queued to the family\'s enabled channels.';
          notice.notifiedAt = now;
        } else {
          notice.notificationStatus = 'failed';
          notice.notificationChannels = [];
          notice.notificationDetail = parents.length
            ? 'No deliverable channel: the family has notifications switched off.'
            : 'No parent account is linked to this student.';
        }
        await notice.save();
        noticeResult = parents.length
          ? `Family alert ${notice.notificationStatus}.`
          : 'No parent account is linked, so no family alert was sent.';
      }
    }
  } catch {
    noticeResult = 'The register was saved, but the family alert could not be updated.';
  }

  return completed(tool, {
    summary: `${student.firstName} ${student.lastName} marked ${status} on ${date}.${noticeResult ? ` ${noticeResult}` : ''}`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Student', value: `${student.firstName} ${student.lastName}` },
        { label: 'Date', value: date },
        { label: 'Status', value: status },
        { label: 'Correction', value: previous ? 'Yes' : 'No' }
      ]
    }],
    audit: auditMeta('attendance_mark', 'attendance', `${student.studentId}:${date}`, { status, date, correction: !!previous })
  });
}

// ---------------------------------------------------------------------------
// Marks
// ---------------------------------------------------------------------------

async function enterMark(ctx, args = {}, options = {}) {
  const tool = 'enter_mark';
  if (!ctxCan(ctx, PERMISSIONS.RESULTS_ENTRY)) {
    return denied(ctx, tool, 'Marks are entered by teachers and the academic office. Directors and the registrar do not write marks.');
  }

  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');
  const subject = await findSubject(ctx, args, student);
  if (!subject) return invalid(tool, 'Choose a subject that exists for this student\'s grade.');

  const semester = Number(args.semester || 1);
  if (![1, 2].includes(semester)) return invalid(tool, 'Semester must be 1 or 2.');
  const score = Number(args.score);
  if (!Number.isFinite(score) || score < 0 || score > 100) return invalid(tool, 'Enter a mark between 0 and 100.');

  if (ctx.isHomeroomTeacher) {
    const classes = await homeroomClasses(ctx);
    if (!classes.includes(classKeyOf(student.grade, student.section))) {
      return denied(ctx, tool, 'You can only enter marks for your own homeroom class.');
    }
  } else if (ctx.isSubjectTeacher) {
    const subjectIds = await subjectAssignmentIds(ctx);
    if (!subjectIds.includes(String(subject._id))) {
      return denied(ctx, tool, 'You can only enter marks for subjects assigned to you.');
    }
  } else if (!ctx.isAcademic) {
    return denied(ctx, tool, 'Your role does not include mark entry.');
  }

  const academicYear = text(args.academicYear, 20) || student.academicYear || '';
  const summary = `Enter ${score} for ${student.firstName} ${student.lastName} in ${subject.name}, semester ${semester}${academicYear ? ` (${academicYear})` : ''}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Mark prepared',
        tone: 'info',
        lines: [summary, 'This overwrites the manual mark for that student, subject and semester.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('mark_entry', 'mark', `${student.studentId}:${subject._id}:${semester}`, { score, semester, academicYear })
    });
  }

  const entry = {
    studentId: student.studentId,
    subjectId: subject._id,
    semester,
    academicYear,
    studentName: `${student.firstName} ${student.lastName}`,
    subjectName: subject.name,
    grade: student.grade,
    section: student.section
  };
  const previous = await loadPreviousMarks({ schoolId: ctx.schoolId, entries: [entry] });
  const mark = await Mark.findOneAndUpdate(
    { schoolId: ctx.schoolId, studentId: student.studentId, subjectId: subject._id, semester, academicYear },
    { $set: { manualScore: score, score, scoreSource: 'manual' } },
    { upsert: true, returnDocument: 'after' }
  );
  // Same responsible-teacher notification the marks grid sends. Best-effort.
  await publishMarkChanges({
    schoolId: ctx.schoolId,
    actor: { adminId: ctx.identity.id, fullName: ctx.identity.name },
    entries: [entry],
    previous
  });

  return completed(tool, {
    summary: `Mark saved: ${score}/100 for ${student.firstName} ${student.lastName} in ${subject.name}.`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Student', value: `${student.firstName} ${student.lastName}` },
        { label: 'Subject', value: subject.name },
        { label: 'Semester', value: semester },
        { label: 'Mark', value: `${score}/100` }
      ]
    }],
    audit: auditMeta('mark_entry', 'mark', mark._id, {
      studentId: student.studentId, subjectId: String(subject._id), score, semester, academicYear
    })
  });
}

// ---------------------------------------------------------------------------
// Assignments
// ---------------------------------------------------------------------------

async function teacherAssignmentScope(ctx, student, subject) {
  if (ctx.isDirector || ctx.isAcademic) return { ok: true };
  if (ctx.isHomeroomTeacher) {
    const classes = await homeroomClasses(ctx);
    if (!classes.includes(classKeyOf(student.grade, student.section))) {
      return { ok: false, message: 'You can only create work for your own homeroom class.' };
    }
    return { ok: true };
  }
  if (ctx.isSubjectTeacher) {
    const subjectIds = await subjectAssignmentIds(ctx);
    if (!subject || !subjectIds.includes(String(subject._id))) {
      return { ok: false, message: 'You can only create work for subjects and classes assigned to you.' };
    }
    const assigned = await TeacherAssignment.findOne({
      schoolId: ctx.schoolId,
      adminId: ctx.identity.id,
      assignmentType: 'subject',
      subjectId: subject._id,
      $and: [
        { $or: [{ gradeLevel: null }, { gradeLevel: student.grade }] },
        { $or: [{ section: null }, { section: '' }, { section: student.section }] }
      ]
    }).lean();
    if (!assigned) return { ok: false, message: 'You can only create work for subjects and classes assigned to you.' };
    return { ok: true };
  }
  return { ok: false, message: 'Your role does not include assignment management.' };
}

async function createAssignment(ctx, args = {}, options = {}) {
  const tool = 'create_assignment';
  if (!ctxCan(ctx, PERMISSIONS.ASSIGNMENTS_MANAGE)) {
    return denied(ctx, tool, 'Assignment management is available to teachers and the director.');
  }

  const title = text(args.title, MAX_TITLE);
  if (!title) return invalid(tool, 'Give the assignment a title.');
  const description = text(args.description, MAX_TEXT);
  const status = args.status === 'draft' ? 'draft' : 'published';
  const maxScore = args.maxScore == null || args.maxScore === '' ? 100 : Number(args.maxScore);
  if (!Number.isFinite(maxScore) || maxScore <= 0 || maxScore > 10000) {
    return invalid(tool, 'Maximum score must be between 1 and 10000.');
  }
  let dueDate = null;
  if (args.dueDate) {
    dueDate = new Date(args.dueDate);
    if (Number.isNaN(dueDate.getTime())) return invalid(tool, 'The due date is not valid.');
  }

  const gradeLevel = args.gradeLevel != null ? Number(args.gradeLevel) : (ctx.isHomeroomTeacher ? ctx.homeroomGrade : null);
  if (gradeLevel != null && (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12)) {
    return invalid(tool, 'Grade must be between 1 and 12.');
  }
  const section = text(args.section, 30).toUpperCase() || (ctx.isHomeroomTeacher ? String(ctx.homeroomSection || '').toUpperCase() : '');
  const stream = text(args.stream, 30).toUpperCase();

  let subject = null;
  if (args.subjectId || args.subjectName) {
    subject = await findSubject(ctx, args, gradeLevel != null ? { grade: gradeLevel } : null);
    if (!subject) return invalid(tool, 'Choose a subject that exists for that grade.');
  }

  if (ctx.isHomeroomTeacher || ctx.isSubjectTeacher) {
    const scope = await teacherAssignmentScope(ctx, { grade: gradeLevel, section }, subject);
    if (!scope.ok) return denied(ctx, tool, scope.message);
  }

  const summary = `Create ${status === 'draft' ? 'a draft' : 'a published'} assignment "${title}"${gradeLevel ? ` for Grade ${gradeLevel}${section ? '-' + section : ''}` : ''}${subject ? ` in ${subject.name}` : ''}${dueDate ? `, due ${dueDate.toISOString().slice(0, 10)}` : ''}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Assignment prepared',
        tone: 'info',
        lines: [summary, status === 'published' ? 'Publishing notifies the class.' : 'Draft stays hidden from students.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('assignment_create', 'assignment', '', { title, gradeLevel, section, status })
    });
  }

  const assignment = await Assignment.create({
    schoolId: ctx.schoolId,
    title,
    description,
    subjectId: subject ? subject._id : null,
    subjectName: subject ? subject.name : text(args.subjectName, 120),
    gradeLevel,
    section,
    stream,
    dueDate,
    maxScore,
    status,
    publishedAt: status === 'published' ? new Date() : null,
    assignedByType: 'admin',
    assignedById: String(ctx.identity.id),
    assignedByName: ctx.identity.name || 'Staff'
  });

  return completed(tool, {
    summary: `Assignment created: ${assignment.title}.`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Title', value: assignment.title },
        { label: 'Class', value: gradeLevel ? `Grade ${gradeLevel}${section ? '-' + section : ''}` : 'All grades' },
        { label: 'Status', value: status },
        { label: 'Max score', value: maxScore }
      ]
    }],
    audit: auditMeta('assignment_create', 'assignment', assignment._id, { title, gradeLevel, section, status }),
    extra: { assignmentId: String(assignment._id) }
  });
}

async function gradeSubmission(ctx, args = {}, options = {}) {
  const tool = 'grade_submission';
  if (!ctxCan(ctx, PERMISSIONS.ASSIGNMENTS_GRADE)) {
    return denied(ctx, tool, 'Grading is available to teachers and the director.');
  }

  let submission = null;
  if (args.submissionId && mongoose.isValidObjectId(args.submissionId)) {
    submission = await AssignmentSubmission.findOne({ _id: args.submissionId, schoolId: ctx.schoolId });
  }
  if (!submission && args.assignmentId && mongoose.isValidObjectId(args.assignmentId) && args.studentId) {
    submission = await AssignmentSubmission.findOne({
      schoolId: ctx.schoolId,
      assignmentId: args.assignmentId,
      studentId: text(args.studentId, 40)
    });
  }
  if (!submission) return notFound(tool, 'No matching submission was found in your school.');

  const assignment = await Assignment.findOne({ _id: submission.assignmentId, schoolId: ctx.schoolId }).lean();
  if (!isOwnAssignment(assignment, ctx)) {
    return denied(ctx, tool, 'You can only grade submissions for assignments you created.');
  }

  const maxScore = Number(assignment.maxScore || 100);
  let score = null;
  if (args.score !== null && args.score !== undefined && args.score !== '') {
    score = Number(args.score);
    if (!Number.isFinite(score)) return invalid(tool, 'Score must be a number.');
    if (score < 0) return invalid(tool, 'Score cannot be negative.');
    if (score > maxScore) return invalid(tool, `Score cannot exceed the assignment maximum of ${maxScore}.`);
  }
  const feedback = text(args.feedback, 5000);
  if (score == null && !feedback) return invalid(tool, 'Add a score or feedback before grading.');

  const summary = `Grade ${submission.studentId} on "${assignment.title}"${score == null ? ' with feedback only' : ` at ${score}/${maxScore}`}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Grade prepared',
        tone: 'info',
        lines: [summary, 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('assignment_grade', 'assignmentSubmission', submission._id, { score, maxScore })
    });
  }

  const updated = await AssignmentSubmission.findOneAndUpdate(
    { _id: submission._id, schoolId: ctx.schoolId },
    {
      $set: {
        score,
        feedback,
        status: score != null ? 'graded' : 'submitted',
        gradedAt: score != null ? new Date() : null
      }
    },
    { returnDocument: 'after' }
  );

  return completed(tool, {
    summary: `Submission graded${score == null ? '' : `: ${score}/${maxScore}`}.`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Student', value: submission.studentId },
        { label: 'Assignment', value: assignment.title },
        { label: 'Score', value: score == null ? '—' : `${score}/${maxScore}` },
        { label: 'Status', value: updated.status }
      ]
    }],
    audit: auditMeta('assignment_grade', 'assignmentSubmission', submission._id, { score, maxScore, feedbackProvided: Boolean(feedback) })
  });
}

async function submitAssignment(ctx, args = {}, options = {}) {
  const tool = 'submit_assignment';
  if (ctx.portal !== 'student') return denied(ctx, tool, 'Only a student can submit their own assignment.');

  const id = text(args.assignmentId || args.id, 40);
  if (!mongoose.isValidObjectId(id)) return invalid(tool, 'Choose an assignment to submit.');
  const assignment = await Assignment.findOne({
    _id: id,
    schoolId: ctx.schoolId,
    status: { $ne: 'draft' },
    $and: [
      { $or: [{ gradeLevel: ctx.student.grade }, { gradeLevel: null }, { gradeLevel: { $exists: false } }] },
      { $or: [{ section: '' }, { section: null }, { section: ctx.student.section || '' }] },
      { $or: [{ stream: '' }, { stream: null }, { stream: ctx.student.stream || '' }] }
    ]
  }).lean();
  if (!assignment) return notFound(tool, 'That assignment is not available to your class.');

  const content = text(args.content, MAX_TEXT);
  if (!content) return invalid(tool, 'Add your response before submitting. File uploads are not supported from chat.');

  const existing = await AssignmentSubmission.findOne({
    schoolId: ctx.schoolId,
    assignmentId: assignment._id,
    studentId: ctx.student.studentId
  }).lean();
  if (existing) return invalid(tool, 'You have already submitted this assignment.');

  const summary = `Submit your response to "${assignment.title}".`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Submission prepared',
        tone: 'info',
        lines: [summary, 'Your work will be handed in and cannot be edited from chat afterwards.', 'Nothing is submitted until you confirm.']
      }],
      audit: auditMeta('assignment_submit', 'assignmentSubmission', '', { assignmentId: String(assignment._id) })
    });
  }

  const submittedAt = new Date();
  let submission;
  try {
    submission = await AssignmentSubmission.create({
      schoolId: ctx.schoolId,
      assignmentId: assignment._id,
      studentId: ctx.student.studentId,
      studentName: `${ctx.student.firstName} ${ctx.student.lastName}`,
      content,
      status: 'submitted',
      isLate: assignment.dueDate ? submittedAt > new Date(assignment.dueDate) : false,
      submittedAt
    });
  } catch (err) {
    if (err && err.code === 11000) return invalid(tool, 'You have already submitted this assignment.');
    throw err;
  }

  return completed(tool, {
    summary: `Submitted "${assignment.title}".`,
    affected: 1,
    blocks: [{
      type: 'insight',
      tone: 'success',
      title: 'Assignment submitted',
      lines: [
        `${assignment.title}`,
        submission.isLate ? 'Marked late because it was submitted after the due date.' : 'Submitted on time.',
        'Your teacher will see it in their grading queue.'
      ]
    }],
    audit: auditMeta('assignment_submit', 'assignmentSubmission', submission._id, { assignmentId: String(assignment._id), late: submission.isLate })
  });
}

// ---------------------------------------------------------------------------
// Academic structure, report cards, timetable
// ---------------------------------------------------------------------------

async function createSubject(ctx, args = {}, options = {}) {
  const tool = 'create_subject';
  if (!ctxCan(ctx, PERMISSIONS.ACADEMICS_STRUCTURE_EDIT)) {
    return denied(ctx, tool, 'Curriculum structure is the academic coordinator\'s workspace. The director can read it but does not edit it.');
  }
  const name = text(args.name || args.subjectName, 120);
  const gradeLevel = Number(args.gradeLevel != null ? args.gradeLevel : args.grade);
  const stream = text(args.stream, 40) || null;
  const isEes = args.isEes === true || args.isEes === 'true';

  if (!name) return invalid(tool, 'Give the subject a name.');
  if (!Number.isInteger(gradeLevel) || gradeLevel < 0 || gradeLevel > 13) return invalid(tool, 'Grade must be between 0 and 13.');

  const summary = `Create ${name} for Grade ${gradeLevel}${stream ? ` (${stream})` : ''}${isEes ? ' as a Decisive subject' : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Subject prepared',
        tone: 'info',
        lines: [summary, 'The existing curriculum service will reject duplicates and invalid streams.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('subject_create', 'subject', '', { name, gradeLevel, stream })
    });
  }

  try {
    const { subject } = await subjectCenter.createSubject({
      schoolId: ctx.schoolId,
      body: { name, gradeLevel, stream, isEes },
      actor: { adminId: ctx.identity.id, name: ctx.identity.name }
    });
    return completed(tool, {
      summary: `Subject created: ${subject.name} (Grade ${subject.gradeLevel}${subject.stream ? `, ${subject.stream}` : ''}).`,
      affected: 1,
      blocks: [{
        type: 'stats',
        items: [
          { label: 'Subject', value: subject.name },
          { label: 'Grade', value: subject.gradeLevel },
          { label: 'Stream', value: subject.stream || 'General' },
          { label: 'Decisive', value: subject.isEes ? 'Yes' : 'No' }
        ]
      }],
      audit: auditMeta('subject_create', 'subject', subject._id, { name: subject.name, gradeLevel: subject.gradeLevel })
    });
  } catch (err) {
    if (err && err.name === 'SubjectError') return invalid(tool, err.message);
    throw err;
  }
}

async function generateReportCards(ctx, args = {}, options = {}) {
  const tool = 'generate_report_cards';
  if (!ctx.isAcademic && !ctx.isDirector) {
    return denied(ctx, tool, 'Only the academic coordinator or the director can generate report cards.');
  }
  const grade = Number(args.grade != null ? args.grade : args.gradeLevel);
  if (!Number.isInteger(grade) || grade < 1 || grade > 12) return invalid(tool, 'Choose a grade between 1 and 12.');
  const section = text(args.section, 30).toUpperCase();
  const academicYear = text(args.academicYear, 20);

  const summary = `Generate report cards for Grade ${grade}${section ? `-${section}` : ' (all sections)'}${academicYear ? `, ${academicYear}` : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 0,
      blocks: [{
        type: 'insight',
        title: 'Report-card generation prepared',
        tone: 'info',
        lines: [summary, 'Uses the existing report-card service and preserves published cards.', 'Nothing is generated until you confirm.']
      }],
      audit: auditMeta('report_card_generate', 'class', `${grade}${section ? `-${section}` : ''}`, { academicYear })
    });
  }

  const out = await reportCard.generateForClass({
    schoolId: ctx.schoolId,
    grade,
    section,
    academicYear,
    actor: { id: ctx.identity.id, name: ctx.identity.name }
  });
  const affected = (out.created || 0) + (out.updated || 0);

  return completed(tool, {
    summary: `Report cards processed for ${out.students || 0} student(s): ${out.created || 0} created, ${out.updated || 0} updated, ${out.unchanged || 0} unchanged${out.publishedProtected ? `, ${out.publishedProtected} published cards protected` : ''}.`,
    affected,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Students', value: out.students || 0 },
        { label: 'Created', value: out.created || 0 },
        { label: 'Updated', value: out.updated || 0 },
        { label: 'Unchanged', value: out.unchanged || 0 },
        { label: 'Needs review', value: out.needsReview || 0 }
      ]
    }],
    audit: auditMeta('report_card_generate', 'class', `${grade}${section ? `-${section}` : ''}`, {
      academicYear, students: out.students, created: out.created, updated: out.updated
    })
  });
}

async function saveTimetableSlot(ctx, args = {}, options = {}) {
  const tool = 'save_timetable_slot';
  if (!ctxCan(ctx, PERMISSIONS.TIMETABLE_EDIT)) {
    return denied(ctx, tool, 'Timetable editing belongs to the academic coordinator. The director can read it but does not schedule lessons.');
  }
  const gradeLevel = Number(args.grade != null ? args.grade : args.gradeLevel);
  const day = Number(args.day);
  const period = Number(args.period);
  if (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) return invalid(tool, 'Choose a grade between 1 and 12.');
  if (!Number.isInteger(day) || day < 1 || day > 7) return invalid(tool, 'Day must be between 1 (Monday) and 7 (Sunday).');
  if (!Number.isInteger(period) || period < 1 || period > 20) return invalid(tool, 'Period must be between 1 and 20.');

  const section = text(args.section, 30).toUpperCase();
  const stream = text(args.stream, 40);
  const subjectName = text(args.subjectName || args.subject, 120);
  let subjectId = args.subjectId && mongoose.isValidObjectId(args.subjectId) ? args.subjectId : null;
  if (!subjectId && subjectName) {
    const subject = await Subject.findOne({
      schoolId: ctx.schoolId,
      gradeLevel,
      name: { $regex: new RegExp(`^${escapeRe(subjectName)}$`, 'i') }
    }).lean();
    if (subject) subjectId = subject._id;
  }
  if (!subjectId && !subjectName) return invalid(tool, 'Choose a subject for the lesson.');

  const summary = `Schedule ${subjectName || 'the selected subject'} for Grade ${gradeLevel}${section ? '-' + section : ''}, day ${day}, period ${period}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Timetable slot prepared',
        tone: 'info',
        lines: [summary, 'The timetable service will still check teacher, room and period conflicts.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('timetable_lesson_create', 'timetableEntry', `${gradeLevel}:${day}:${period}`, { section })
    });
  }

  try {
    const out = await timetableCenter.saveEntry(ctx.schoolId, {
      gradeLevel,
      section,
      stream,
      day,
      period,
      subjectId,
      subjectName,
      teacherId: args.teacherId && mongoose.isValidObjectId(args.teacherId) ? args.teacherId : null,
      room: text(args.room, 80),
      academicYearId: args.academicYearId || undefined
    }, String(ctx.identity.id));
    return completed(tool, {
      summary: `Lesson saved for Grade ${gradeLevel}${section ? '-' + section : ''}, day ${day}, period ${period}.`,
      affected: 1,
      blocks: [{
        type: 'stats',
        items: [
          { label: 'Class', value: `Grade ${gradeLevel}${section ? '-' + section : ''}` },
          { label: 'Day', value: day },
          { label: 'Period', value: period },
          { label: 'Subject', value: (out.entry && out.entry.subjectName) || subjectName || '—' }
        ]
      }],
      audit: auditMeta('timetable_lesson_create', 'timetableEntry', out.entry && out.entry._id, { gradeLevel, day, period, section })
    });
  } catch (err) {
    if (err && err.name === 'TimetableError') return invalid(tool, err.message);
    throw err;
  }
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

async function createEvent(ctx, args = {}, options = {}) {
  const tool = 'create_event';
  if (!ctxCan(ctx, PERMISSIONS.EVENTS_MANAGE)) {
    return denied(ctx, tool, 'Event management is not part of your role.');
  }

  const publish = args.publish === true || args.publish === 'true';
  const allDay = args.allDay === true || args.allDay === 'true' || !text(args.time, 5);
  const body = {
    title: text(args.title, 160),
    summary: text(args.summary, 300),
    description: text(args.description, 8000),
    category: text(args.category, 40) || 'general',
    date: text(args.date || args.startDate, 10),
    time: text(args.time, 5),
    endDate: text(args.endDate, 10),
    endTime: text(args.endTime, 5),
    allDay,
    location: text(args.location, 160),
    locationType: text(args.locationType, 40) || 'campus',
    audience: { roles: ['students', 'parents', 'staff'], grades: [], sections: [], streams: [], staffRoles: [] }
  };
  const { value, errors } = eventService.validateEventPayload(body, {});
  if (errors.length) return invalid(tool, errors[0]);

  const summary = `Create ${publish ? 'and publish' : 'a draft'} event "${value.title}" on ${value.date}${value.time ? ` at ${value.time}` : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Event prepared',
        tone: 'info',
        lines: [summary, publish ? 'Publishing announces it to the selected audience.' : 'The draft stays hidden until published.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('event_create', 'schoolEvent', '', { title: value.title, date: value.date, publish })
    });
  }

  const now = new Date();
  const event = await SchoolEvent.create({
    schoolId: ctx.schoolId,
    ...value,
    status: publish ? 'published' : 'draft',
    publishedAt: publish ? now : null,
    publishedBy: publish ? String(ctx.identity.id) : '',
    publishedByName: publish ? (ctx.identity.name || '') : '',
    createdByType: 'admin',
    createdById: String(ctx.identity.id),
    createdByName: ctx.identity.name || ''
  });
  if (publish) {
    try { await eventService.announceEvent(event, 'published'); } catch { /* notification failure must not undo the event */ }
  }

  return completed(tool, {
    summary: `Event ${publish ? 'created and published' : 'saved as a draft'}: ${event.title} (${event.date}).`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Event', value: event.title },
        { label: 'Date', value: event.date },
        { label: 'Status', value: event.status },
        { label: 'Category', value: event.category }
      ]
    }],
    audit: auditMeta('event_create', 'schoolEvent', event._id, { title: event.title, date: event.date, publish }),
    extra: { eventId: String(event._id) }
  });
}

// ---------------------------------------------------------------------------
// Profiles, student contact, status, admissions
// ---------------------------------------------------------------------------

async function updateMyProfile(ctx, args = {}, options = {}) {
  const tool = 'update_my_profile';
  if (ctx.portal === 'student') {
    const firstName = text(args.firstName, 50);
    const lastName = text(args.lastName, 50);
    if (firstName.length < 1 || lastName.length < 1) return invalid(tool, 'Give both your first and last name.');
    if (firstName.length > 50 || lastName.length > 50) return invalid(tool, 'Each name must be 50 characters or fewer.');
    const summary = `Update your name to ${firstName} ${lastName}.`;
    if (!options.confirmed) {
      return confirmation(tool, { summary, affected: 1, blocks: [{ type: 'insight', title: 'Profile change prepared', tone: 'info', lines: [summary, 'Nothing is saved until you confirm.'] }], audit: auditMeta('profile_update', 'student', ctx.student.studentId, { fields: ['first name', 'last name'] }) });
    }
    const doc = await Student.findOne({ schoolId: ctx.schoolId, studentId: ctx.student.studentId });
    if (!doc) return notFound(tool, 'Student record not found.');
    doc.firstName = firstName;
    doc.lastName = lastName;
    await doc.save();
    return completed(tool, {
      summary: `Your name is now ${firstName} ${lastName}.`,
      affected: 1,
      blocks: [{ type: 'stats', items: [{ label: 'Name', value: `${firstName} ${lastName}` }, { label: 'Student ID', value: doc.studentId }] }],
      audit: auditMeta('profile_update', 'student', doc.studentId, { fields: ['first name', 'last name'] })
    });
  }

  const hasName = args.fullName !== undefined || args.name !== undefined;
  const fullName = text(args.fullName || args.name, 80);
  if (hasName && fullName.length < 2) return invalid(tool, 'Give your full name (at least 2 characters).');
  const emailCheck = validateEmail(args.email);
  if (args.email !== undefined && emailCheck.error) return invalid(tool, emailCheck.error);
  const phoneCheck = validatePhone(args.phone);
  if (args.phone !== undefined && phoneCheck.error) return invalid(tool, phoneCheck.error);
  if (!hasName && args.email === undefined && args.phone === undefined) {
    return invalid(tool, 'Give a new name, email or phone number to update.');
  }

  const fields = [];
  if (hasName) fields.push('display name');
  if (args.email !== undefined) fields.push('email');
  if (args.phone !== undefined) fields.push('phone');

  const summary = `Update your staff profile${hasName ? ` name to ${fullName}` : ''}${args.email ? ', email' : ''}${args.phone ? ', phone' : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{ type: 'insight', title: 'Profile change prepared', tone: 'info', lines: [summary, 'Nothing is saved until you confirm.'] }],
      audit: auditMeta('profile_update', 'admin', ctx.identity.id, { fields })
    });
  }

  const doc = await Admin.findOne({ _id: ctx.identity.id, schoolId: ctx.schoolId });
  if (!doc) return notFound(tool, 'Staff record not found.');
  if (hasName) doc.fullName = fullName;
  if (args.email !== undefined) doc.email = emailCheck.value;
  if (args.phone !== undefined) doc.phone = phoneCheck.value;
  await doc.save();
  return completed(tool, {
    summary: 'Your staff profile was updated.',
    affected: 1,
    blocks: [{ type: 'stats', items: [{ label: 'Name', value: doc.fullName }, { label: 'Email', value: doc.email || '—' }, { label: 'Phone', value: doc.phone || '—' }] }],
    audit: auditMeta('profile_update', 'admin', doc._id, { fields })
  });
}

async function updateStudentContact(ctx, args = {}, options = {}) {
  const tool = 'update_student_contact';
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_EDIT)) {
    return denied(ctx, tool, 'Student record edits belong to the registrar. The director has status authority but not enrollment edits.');
  }
  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');
  const emailCheck = validateEmail(args.email);
  if (args.email !== undefined && emailCheck.error) return invalid(tool, emailCheck.error);
  const phoneCheck = validatePhone(args.phone);
  if (args.phone !== undefined && phoneCheck.error) return invalid(tool, phoneCheck.error);
  if (args.email === undefined && args.phone === undefined) return invalid(tool, 'Give a new email or phone number to update.');

  const summary = `Update contact details for ${student.firstName} ${student.lastName} (${student.studentId})${args.email ? `: email ${emailCheck.value}` : ''}${args.phone ? `, phone ${phoneCheck.value}` : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{ type: 'insight', title: 'Contact update prepared', tone: 'info', lines: [summary, 'Nothing is saved until you confirm.'] }],
      audit: auditMeta('student_contact_update', 'student', student.studentId, { email: args.email !== undefined, phone: args.phone !== undefined })
    });
  }

  if (args.email !== undefined) student.email = emailCheck.value;
  if (args.phone !== undefined) student.phone = phoneCheck.value;
  await student.save();
  return completed(tool, {
    summary: `Contact details updated for ${student.firstName} ${student.lastName}.`,
    affected: 1,
    blocks: [{ type: 'stats', items: [{ label: 'Student', value: `${student.firstName} ${student.lastName}` }, { label: 'Email', value: student.email || '—' }, { label: 'Phone', value: student.phone || '—' }] }],
    audit: auditMeta('student_contact_update', 'student', student.studentId, { email: args.email !== undefined, phone: args.phone !== undefined })
  });
}

function normalizeAllergies(value) {
  const list = Array.isArray(value)
    ? value
    : (typeof value === 'string' || typeof value === 'number' ? String(value).split(',') : []);
  return list
    .filter((item) => typeof item === 'string' || typeof item === 'number')
    .map((item) => text(item, 80))
    .filter(Boolean)
    .slice(0, 20);
}

function stringLengthCheck(value, field, max, required = false) {
  if (typeof value !== 'string' && typeof value !== 'number') {
    return { error: `${field} must be text.` };
  }
  const raw = String(value).trim();
  if (!raw) return required ? { error: `${field} cannot be empty.` } : { value: '' };
  if (raw.length > max) return { error: `${field} must be ${max} characters or fewer.` };
  return { value: raw };
}

function parseNestedValue(value) {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return undefined; }
  }
  return value;
}

const ADDRESS_KEYS = ['country', 'region', 'city', 'subCity', 'woreda', 'kebele', 'houseNumber', 'street', 'postal'];
const MEDICAL_KEYS = ['allergies', 'medications', 'conditions', 'bloodType'];

function normalizeAddress(value) {
  const a = parseNestedValue(value);
  if (!a || typeof a !== 'object' || Array.isArray(a)) return null;
  const out = {};
  for (const key of ADDRESS_KEYS) {
    const v = a[key];
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const cleaned = text(v, 120);
    if (cleaned) out[key] = cleaned;
  }
  return out;
}

function normalizeEmergencyContacts(value) {
  const list = parseNestedValue(value);
  if (!Array.isArray(list)) return { error: 'Emergency contacts must be a list of contact objects.' };
  if (!list.length) return { value: [] };
  if (list.length > 10) return { error: 'Add at most 10 emergency contacts.' };
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const nameCheck = stringLengthCheck(entry.name, 'Emergency contact name', 80, true);
    if (nameCheck.error) return { error: nameCheck.error };
    for (const [label, value] of [
      ['Emergency contact phone', entry.phone],
      ['Emergency contact alternate phone', entry.altPhone],
      ['Emergency contact email', entry.email]
    ]) {
      if (value !== undefined && value !== null && value !== '' && typeof value !== 'string' && typeof value !== 'number') {
        return { error: `${label} must be text.` };
      }
    }
    const phoneCheck = validatePhone(entry.phone || '', { field: 'Emergency contact phone' });
    if (phoneCheck.error) return { error: phoneCheck.error };
    const altPhoneCheck = validatePhone(entry.altPhone || '', { field: 'Emergency contact alternate phone' });
    if (altPhoneCheck.error) return { error: altPhoneCheck.error };
    const emailCheck = validateEmail(entry.email || '');
    if (emailCheck.error) return { error: `Emergency contact: ${emailCheck.error}` };
    out.push({
      name: nameCheck.value,
      relation: (typeof entry.relation === 'string' || typeof entry.relation === 'number') ? text(entry.relation, 60) : '',
      phone: phoneCheck.value,
      altPhone: altPhoneCheck.value,
      email: emailCheck.value,
      address: (typeof entry.address === 'string' || typeof entry.address === 'number') ? text(entry.address, 200) : '',
      isPrimary: !!entry.isPrimary
    });
  }
  if (!out.length) return { error: 'Each emergency contact needs a name.' };
  return { value: out };
}

function normalizeMedicalInfo(value) {
  const m = parseNestedValue(value);
  if (!m || typeof m !== 'object' || Array.isArray(m)) {
    return { error: 'Medical info must be an object with allergies, medications, conditions and blood type.' };
  }
  const out = {};
  for (const key of MEDICAL_KEYS) {
    const v = m[key];
    if (v !== undefined && typeof v !== 'string' && typeof v !== 'number') {
      return { error: `Medical ${key} must be text.` };
    }
    out[key] = text(v == null ? '' : v, key === 'bloodType' ? 10 : 300);
  }
  return { value: out };
}

function parseAgeField(value) {
  if (value === '' || value === null || value === undefined) return { value: null };
  if (typeof value === 'boolean' || typeof value === 'object') return { error: 'Age must be a whole number.' };
  const raw = String(value).trim();
  if (!/^\d{1,3}$/.test(raw)) return { error: 'Age must be a whole number.' };
  const n = Number(raw);
  if (n < 4 || n > 100) return { error: 'Age must be between 4 and 100.' };
  return { value: n };
}

function validateRecordFields(args) {
  const updates = {};
  const labels = [];
  if (args.firstName !== undefined) {
    const check = stringLengthCheck(args.firstName, 'First name', 50, true);
    if (check.error) return { error: check.error };
    updates.firstName = check.value;
    labels.push(`first name "${check.value}"`);
  }
  if (args.lastName !== undefined) {
    const check = stringLengthCheck(args.lastName, 'Last name', 50, true);
    if (check.error) return { error: check.error };
    updates.lastName = check.value;
    labels.push(`last name "${check.value}"`);
  }
  if (args.email !== undefined) {
    if (typeof args.email !== 'string' && typeof args.email !== 'number') {
      return { error: 'Email must be text.' };
    }
    const check = validateEmail(args.email);
    if (check.error) return { error: check.error };
    updates.email = check.value;
    labels.push(`email "${check.value || '(cleared)'}"`);
  }
  if (args.phone !== undefined) {
    if (typeof args.phone !== 'string' && typeof args.phone !== 'number') {
      return { error: 'Phone must be text.' };
    }
    const check = validatePhone(args.phone);
    if (check.error) return { error: check.error };
    updates.phone = check.value;
    labels.push(`phone "${check.value || '(cleared)'}"`);
  }
  if (args.sex !== undefined) {
    if (typeof args.sex !== 'string') return { error: 'Sex must be M or F.' };
    const sex = args.sex.trim().toUpperCase();
    if (!SEX_VALUES.has(sex)) return { error: 'Sex must be M or F.' };
    updates.sex = sex;
    labels.push(`sex ${sex}`);
  }
  if (args.age !== undefined) {
    const check = parseAgeField(args.age);
    if (check.error) return { error: check.error };
    updates.age = check.value;
    labels.push(`age ${check.value == null ? '(cleared)' : check.value}`);
  }
  if (args.faydaId !== undefined) {
    const check = stringLengthCheck(args.faydaId, 'Fayda ID', 60);
    if (check.error) return { error: check.error };
    updates.faydaId = check.value;
    labels.push(`Fayda ID "${check.value || '(cleared)'}"`);
  }
  if (args.allergies !== undefined) {
    if (typeof args.allergies !== 'string' && typeof args.allergies !== 'number' && !Array.isArray(args.allergies)) {
      return { error: 'Allergies must be text or a list of allergy names.' };
    }
    const allergies = normalizeAllergies(args.allergies);
    updates.allergies = allergies;
    labels.push(`allergies ${allergies.length ? allergies.join(', ') : '(cleared)'}`);
  }
  if (args.diet !== undefined) {
    if (typeof args.diet !== 'string') return { error: 'Diet must be text.' };
    const diet = text(args.diet, 30).toLowerCase() || 'regular';
    if (!DIET_VALUES.has(diet)) return { error: `Diet must be one of: ${[...DIET_VALUES].join(', ')}.` };
    updates.diet = diet;
    labels.push(`diet ${diet}`);
  }
  if (args.dietNote !== undefined) {
    const check = stringLengthCheck(args.dietNote, 'Diet note', 500);
    if (check.error) return { error: check.error };
    updates.dietNote = check.value;
    labels.push(`diet note "${check.value || '(cleared)'}"`);
  }
  if (args.address !== undefined) {
    const address = normalizeAddress(args.address);
    if (!address) return { error: 'Address must be an object with address fields.' };
    updates.address = address;
    labels.push('home address');
  }
  if (args.emergencyContacts !== undefined) {
    const contacts = normalizeEmergencyContacts(args.emergencyContacts);
    if (contacts.error) return { error: contacts.error };
    updates.emergencyContacts = contacts.value;
    labels.push(`emergency contacts (${contacts.value.length})`);
  }
  if (args.medicalInfo !== undefined) {
    const medical = normalizeMedicalInfo(args.medicalInfo);
    if (medical.error) return { error: medical.error };
    updates.medicalInfo = medical.value;
    labels.push('medical info');
  }
  if (!labels.length) {
    return { error: `Choose at least one field to update: ${RECORD_FIELDS.join(', ')}.` };
  }
  return { updates, labels };
}

async function updateStudentRecord(ctx, args = {}, options = {}) {
  const tool = 'update_student_record';
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_EDIT)) {
    return denied(ctx, tool, 'Student record edits belong to the registrar. The director and academic coordinator cannot change biographical student data.');
  }
  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');
  const checked = validateRecordFields(args);
  if (checked.error) return invalid(tool, checked.error);

  const name = `${student.firstName} ${student.lastName}`;
  const summary = `Update ${name} (${student.studentId}): ${checked.labels.join(', ')}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Student record update prepared',
        tone: 'info',
        lines: [summary, 'Uses the same field validation as the registrar student record.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('student_record_update', 'student', student.studentId, { fields: Object.keys(checked.updates) })
    });
  }

  for (const [key, value] of Object.entries(checked.updates)) {
    student[key] = value;
    if (['allergies', 'address', 'emergencyContacts', 'medicalInfo'].includes(key)) {
      student.markModified(key);
    }
  }
  await student.save();

  return completed(tool, {
    summary: `Updated ${student.firstName} ${student.lastName} (${student.studentId}): ${checked.labels.join(', ')}.`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Student', value: `${student.firstName} ${student.lastName}` },
        { label: 'ID', value: student.studentId },
        { label: 'Fields updated', value: Object.keys(checked.updates).length }
      ]
    }],
    audit: auditMeta('student_record_update', 'student', student.studentId, { fields: Object.keys(checked.updates) })
  });
}

function parsePlacementArgs(args, student) {
  const provided = PLACEMENT_FIELDS.filter((key) => args[key] !== undefined);
  if (!provided.length) return { error: 'Choose at least one placement field to update: grade, section or stream.' };
  const before = { grade: student.grade, section: student.section, stream: student.stream || null };
  const next = { ...before };

  if (args.grade !== undefined) {
    const raw = String(args.grade).trim();
    if (!/^\d{1,2}$/.test(raw)) return { error: 'Grade must be a whole number between 0 and 12.' };
    const grade = Number(raw);
    if (!Number.isInteger(grade) || grade < 0 || grade > 12) return { error: 'Grade must be a whole number between 0 and 12.' };
    next.grade = grade;
  }
  if (args.section !== undefined) {
    const section = text(args.section, 4).toUpperCase();
    if (!/^[A-Z0-9]{1,4}$/.test(section)) return { error: 'Section must be 1-4 letters or digits.' };
    next.section = section;
  }
  if (args.stream !== undefined) {
    const stream = text(args.stream, 40);
    if (stream) {
      const match = VALID_STREAMS.find((item) => item.toLowerCase() === stream.toLowerCase());
      if (!match) return { error: 'Stream must be Social Science or Natural Science.' };
      next.stream = match;
    } else {
      next.stream = null;
    }
  }
  if (next.grade > 10) {
    if (!next.stream || !VALID_STREAMS.includes(next.stream)) {
      return { error: 'A stream (Social Science or Natural Science) is required for grades above 10.' };
    }
  } else {
    next.stream = null;
  }
  const placementChanged = PLACEMENT_FIELDS.filter((key) => String(before[key] ?? '') !== String(next[key] ?? ''));
  if (!placementChanged.length) return { error: 'That placement is already the student\'s current placement.' };
  return { before, after: next, placementChanged };
}

async function updateStudentPlacement(ctx, args = {}, options = {}) {
  const tool = 'update_student_placement';
  if (!ctx.isRegistrar && !ctx.isAcademic) {
    return denied(ctx, tool, 'Student placement edits belong to the registrar or the academic coordinator.');
  }
  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');
  const checked = parsePlacementArgs(args, student);
  if (checked.error) return invalid(tool, checked.error);

  const describe = (p) => `Grade ${p.grade}-${p.section || ''}${p.stream ? ` (${p.stream})` : ''}`;
  const summary = `Update placement for ${student.firstName} ${student.lastName} (${student.studentId}): ${describe(checked.before)} → ${describe(checked.after)}.`;

  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Placement change prepared',
        tone: 'info',
        lines: [summary, 'The student will move to the new class placement; grade and stream rules still apply.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta('student_placement_update', 'student', student.studentId, {
        before: checked.before,
        after: checked.after,
        placementChanged: checked.placementChanged
      })
    });
  }

  student.grade = checked.after.grade;
  student.section = checked.after.section;
  student.stream = checked.after.stream;
  await student.save();

  return completed(tool, {
    summary: `Placement updated for ${student.firstName} ${student.lastName} (${student.studentId}): ${describe(checked.after)}.`,
    affected: 1,
    blocks: [{
      type: 'stats',
      items: [
        { label: 'Student', value: `${student.firstName} ${student.lastName}` },
        { label: 'Before', value: describe(checked.before) },
        { label: 'After', value: describe(checked.after) }
      ]
    }],
    audit: auditMeta('student_placement_update', 'student', student.studentId, {
      before: checked.before,
      after: checked.after,
      placementChanged: checked.placementChanged
    })
  });
}

async function rejectApplication(ctx, args = {}, options = {}) {
  const tool = 'reject_application';
  if (!ctx.isRegistrar) return denied(ctx, tool, 'Admission decisions belong to the registrar workspace.');
  const id = text(args.registrationId || args.id, 40);
  let registration = null;
  if (mongoose.isValidObjectId(id)) {
    registration = await Registration.findOne({ _id: id, schoolId: ctx.schoolId });
  }
  if (!registration) {
    const q = text(args.applicationNumber || args.q, 80);
    if (!q) return invalid(tool, 'Choose an application to reject.');
    registration = await Registration.findOne({
      schoolId: ctx.schoolId,
      $or: [
        { applicationNumber: { $regex: new RegExp(`^${escapeRe(q)}$`, 'i') } },
        { 'studentInfo.fullName': { $regex: new RegExp(escapeRe(q), 'i') } }
      ]
    });
  }
  if (!registration) return notFound(tool, 'No matching application was found in your school.');
  if (registration.status === 'approved') return invalid(tool, 'An approved registration cannot be rejected.');
  if (registration.status === 'rejected') return invalid(tool, 'This application is already rejected.');
  const reason = text(args.reason, MAX_REASON);
  if (!reason) return invalid(tool, 'Enter the reason for rejecting this application.');

  const applicant = registration.studentInfo?.fullName || registration.applicationNumber || String(registration._id);
  const summary = `Reject application ${applicant}. Reason: ${reason}`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{ type: 'insight', title: 'Rejection prepared', tone: 'warning', lines: [summary, 'Nothing is saved until you confirm.'] }],
      audit: auditMeta('registration_reject', 'registration', registration._id, { reason })
    });
  }

  registration.status = 'rejected';
  registration.rejectionReason = reason;
  registration.reviewedBy = ctx.identity.name || String(ctx.identity.id);
  registration.reviewedAt = new Date();
  await registration.save();
  return completed(tool, {
    summary: `Application rejected: ${applicant}.`,
    affected: 1,
    blocks: [{ type: 'stats', items: [{ label: 'Applicant', value: applicant }, { label: 'Status', value: 'rejected' }, { label: 'Reason', value: reason }] }],
    audit: auditMeta('registration_reject', 'registration', registration._id, { reason })
  });
}

async function setStudentStatus(ctx, args = {}, options = {}) {
  const tool = 'set_student_status';
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_STATUS) || !ctx.isDirector) {
    return denied(ctx, tool, 'Student suspension and restoration are the director\'s decision.');
  }
  const action = text(args.action || args.status, 20).toLowerCase();
  if (!['suspend', 'restore', 'suspended', 'active'].includes(action)) {
    return invalid(tool, 'Choose suspend or restore.');
  }
  const suspend = action === 'suspend' || action === 'suspended';
  const student = await findStudent(ctx, args);
  if (!student) return notFound(tool, 'No student matched that name or ID.');
  const reason = text(args.reason, 300) || (suspend ? 'Suspended by director' : 'Restored by director');

  const summary = `${suspend ? 'Suspend' : 'Restore'} ${student.firstName} ${student.lastName} (${student.studentId})${suspend ? `: ${reason}` : ''}.`;
  if (!options.confirmed) {
    return confirmation(tool, {
      summary,
      affected: 1,
      blocks: [{
        type: 'insight',
        title: 'Status change prepared',
        tone: suspend ? 'warning' : 'info',
        lines: [summary, suspend ? 'A suspended student cannot sign in until restored.' : 'The student will be able to sign in again.', 'Nothing is saved until you confirm.']
      }],
      audit: auditMeta(suspend ? 'student_suspend' : 'student_restore', 'student', student.studentId, { reason })
    });
  }

  student.isSuspended = suspend;
  student.suspensionReason = suspend ? reason : '';
  student.status = suspend ? 'suspended' : 'active';
  student.isOnline = false;
  student.statusHistory.push({
    status: suspend ? 'suspended' : 'active',
    reason,
    changedBy: ctx.identity.name || String(ctx.identity.id)
  });
  await student.save();

  return completed(tool, {
    summary: `${student.firstName} ${student.lastName} is now ${suspend ? 'suspended' : 'active'}.`,
    affected: 1,
    blocks: [{ type: 'stats', items: [{ label: 'Student', value: `${student.firstName} ${student.lastName}` }, { label: 'Status', value: student.status }, { label: 'Reason', value: reason }] }],
    audit: auditMeta(suspend ? 'student_suspend' : 'student_restore', 'student', student.studentId, { reason })
  });
}

// ---------------------------------------------------------------------------
// Public tool map
// ---------------------------------------------------------------------------

const actions = {
  navigate,
  request_leave: requestLeave,
  decide_leave: decideLeave,
  record_attendance: recordAttendance,
  enter_mark: enterMark,
  create_assignment: createAssignment,
  grade_submission: gradeSubmission,
  submit_assignment: submitAssignment,
  create_subject: createSubject,
  generate_report_cards: generateReportCards,
  save_timetable_slot: saveTimetableSlot,
  create_event: createEvent,
  update_my_profile: updateMyProfile,
  update_student_contact: updateStudentContact,
  update_student_record: updateStudentRecord,
  update_student_placement: updateStudentPlacement,
  reject_application: rejectApplication,
  set_student_status: setStudentStatus
};

module.exports = {
  actions,
  NAV_PAGES,
  NAV_ALIASES,
  normalizePage,
  // exported for tests / reuse
  parseDateRange,
  approverRolesFor,
  isOwnAssignment
};
