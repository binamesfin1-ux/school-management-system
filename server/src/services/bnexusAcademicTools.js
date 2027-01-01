const {
  Student, Subject, Mark, TeacherAssignment, Exam, TimetableEntry,
  Assignment, AssignmentSubmission, Registration, AbsenceRequest,
  SchoolEvent, Admin, TransferRequest, PassRule
} = require('../models');
const { getCurrentAcademicYear, configuredGrades } = require('./academicYear');
const { readinessFor } = require('./promotion');
const { transcriptFor } = require('./reportCard');
const { buildSchoolAnalytics } = require('./schoolAnalytics');
const { studentAudienceQuery, staffMatchesAudience, categoryMeta } = require('./events');
const { ctxCan, PERMISSIONS } = require('./bnexusContext');
const { staffAbsencePath } = require('../utils/staffWorkspace');

const MAX_ROWS = 20;
const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const TEACHER_ROLES = new Set(['homeroom_teacher', 'subject_teacher']);
const DIRECTOR_ROLES = new Set(['admin', 'director']);

// AI answers must open the workspace the staff member can actually use: the
// restored teacher workspace lives under /teacher, while coordinators and the
// director keep their /admin pages.
function teachingLink(ctx, page, adminPath) {
  return TEACHER_ROLES.has(ctx.role) ? `/teacher/${page}` : adminPath;
}

const DATE_ONLY = () => new Date().toISOString().slice(0, 10);

function makeResult({ tool, level = 1, affected = 0, blocks = [], summary = '', requiresConfirmation = false }) {
  return { ok: true, tool, level, affected, blocks, summary, requiresConfirmation };
}

function denied(role, tool, detail) {
  return {
    ok: false,
    reason: 'denied',
    tool,
    blocks: [{
      type: 'denied',
      title: 'This is outside your access',
      body: detail || `As a ${role}, you don't have permission to run that operation. I can help you with what EduProject already allows ${role === 'student' ? 'your account' : 'your role'} to access.`
    }],
    summary: 'Request denied by the permission layer.'
  };
}

function nameOf(student) {
  return `${student.firstName || ''} ${student.lastName || ''}`.trim() || student.studentId;
}

function roleLabel(role) {
  return ({
    admin: 'Director',
    director: 'Director',
    academics: 'Academic coordinator',
    registrar: 'Registrar',
    homeroom_teacher: 'Homeroom teacher',
    subject_teacher: 'Subject teacher',
    cafeteria_manager: 'Cafeteria manager'
  })[role] || role;
}

function isDirector(ctx) {
  return DIRECTOR_ROLES.has(ctx.role);
}

function dash(value) {
  return value === null || value === undefined || value === '' ? '-' : value;
}

function dayLabel(day) {
  return DAYS[Number(day) - 1] || `Day ${day}`;
}

function slotTime(entry) {
  if (entry.startTime && entry.endTime) return `${entry.startTime}-${entry.endTime}`;
  return entry.startTime || entry.endTime || '-';
}

function sectionMatches(value, section) {
  if (!value) return true;
  return !section || String(value) === String(section);
}

function streamMatches(value, stream) {
  if (!value) return true;
  return !stream || String(value) === String(stream);
}

async function timetableEntriesForClass(ctx, academicYear) {
  const s = ctx.student;
  const query = { schoolId: ctx.schoolId, gradeLevel: s.grade };
  if (academicYear) {
    query.$or = [{ academicYearId: academicYear._id }, { academicYearId: null }];
  }
  const entries = await TimetableEntry
    .find(query)
    .sort({ day: 1, period: 1 })
    .lean();
  return entries.filter((e) => sectionMatches(e.section, s.section) && streamMatches(e.stream, s.stream));
}

async function selfTimetable(ctx) {
  const year = await getCurrentAcademicYear(ctx.schoolId);
  const entries = await timetableEntriesForClass(ctx, year);
  if (!entries.length) {
    return makeResult({
      tool: 'self_timetable',
      summary: 'No timetable has been published for your class yet.',
      blocks: [{ type: 'insight', tone: 'info', title: 'Timetable not published', lines: ['Your school has not published a timetable for this class and academic year yet.'] }]
    });
  }
  const todayDay = ((new Date().getDay() + 6) % 7) + 1;
  const today = entries.filter((e) => Number(e.day) === todayDay);
  return makeResult({
    tool: 'self_timetable',
    affected: entries.length,
    summary: `Your class has ${entries.length} lessons this week${today.length ? `; today: ${today.map((e) => `${e.subjectName || 'Lesson'} (${slotTime(e)})`).join(', ')}` : '; no lessons today'}.`,
    blocks: [
      {
        type: 'table',
        title: `Weekly timetable - Grade ${ctx.student.grade}-${ctx.student.section}${ctx.student.stream ? ` (${ctx.student.stream})` : ''}`,
        columns: ['Day', 'Period', 'Time', 'Subject', 'Teacher', 'Room'],
        rows: entries.slice(0, 60).map((e) => [dayLabel(e.day), e.period, slotTime(e), e.subjectName || '-', e.teacherName || '-', e.room || '-'])
      },
      { type: 'action', title: 'Open the timetable', body: 'You can view and print the same schedule from your timetable page.', actions: [{ kind: 'link', label: 'My timetable', href: '/student/timetable' }] }
    ]
  });
}

async function myTimetable(ctx) {
  if (!ctx.admin || !(TEACHER_ROLES.has(ctx.role) || isDirector(ctx) || ctx.role === 'academics')) {
    return denied(ctx.role, 'my_timetable');
  }
  const year = await getCurrentAcademicYear(ctx.schoolId);
  const query = { schoolId: ctx.schoolId, teacherId: ctx.admin._id };
  if (year) query.$or = [{ academicYearId: year._id }, { academicYearId: null }];
  const entries = await TimetableEntry.find(query).sort({ day: 1, period: 1 }).lean();
  if (!entries.length) {
    return makeResult({
      tool: 'my_timetable',
      summary: 'No lessons are assigned to you in the published timetable.',
      blocks: [{ type: 'insight', tone: 'info', title: 'No teaching slots', lines: ['The published timetable does not currently assign any lessons to your account.'] }]
    });
  }
  const todayDay = ((new Date().getDay() + 6) % 7) + 1;
  const today = entries.filter((e) => Number(e.day) === todayDay);
  return makeResult({
    tool: 'my_timetable',
    affected: entries.length,
    summary: `You teach ${entries.length} lesson(s) per week${today.length ? `; today (${dayLabel(todayDay)}): ${today.map((e) => `Grade ${e.gradeLevel}${e.section || ''} ${e.subjectName || 'lesson'} ${slotTime(e)}`).join(', ')}` : `; no lessons today (${dayLabel(todayDay)})`}.`,
    blocks: [
      {
        type: 'table',
        title: 'My weekly schedule',
        columns: ['Day', 'Period', 'Time', 'Class', 'Subject', 'Room'],
        rows: entries.slice(0, 60).map((e) => [dayLabel(e.day), e.period, slotTime(e), `Grade ${e.gradeLevel}${e.section ? `-${e.section}` : ''}`, e.subjectName || '-', e.room || '-'])
      },
      { type: 'action', title: 'Open my schedule', body: 'Your full teaching timetable is available in the schedule workspace.', actions: [{ kind: 'link', label: 'My schedule', href: teachingLink(ctx, 'my-schedule', '/admin/my-schedule') }] }
    ]
  });
}

async function classAssignments(ctx, student) {
  const query = { schoolId: ctx.schoolId, status: 'published', gradeLevel: student.grade };
  const assignments = await Assignment.find(query).sort({ dueDate: 1, createdAt: -1 }).limit(60).lean();
  return assignments.filter((a) => sectionMatches(a.section, student.section) && streamMatches(a.stream, student.stream));
}

async function selfAssignments(ctx) {
  const s = ctx.student;
  const assignments = await classAssignments(ctx, s);
  if (!assignments.length) {
    return makeResult({
      tool: 'self_assignments',
      summary: 'No assignments have been published for your class yet.',
      blocks: [{ type: 'insight', tone: 'info', title: 'No assignments', lines: ['Your teachers have not published any assignments for this class.'] }]
    });
  }
  const ids = assignments.map((a) => a._id);
  const submissions = await AssignmentSubmission.find({ schoolId: ctx.schoolId, studentId: s.studentId, assignmentId: { $in: ids } })
    .select('assignmentId status score submittedAt')
    .lean();
  const byAssignment = new Map(submissions.map((sub) => [String(sub.assignmentId), sub]));
  const now = Date.now();
  const rows = assignments.map((a) => {
    const sub = byAssignment.get(String(a._id));
    const due = a.dueDate ? new Date(a.dueDate) : null;
    const pastDue = !!(due && due.getTime() < now);
    // Work handed in after the due date is still late until it is graded. Label
    // it Overdue for the student so a past-due item never reads as on time.
    const late = !!(sub && pastDue && sub.status !== 'graded');
    const overdue = pastDue && (!sub || late);
    const state = sub
      ? (sub.status === 'graded' ? `Graded${sub.score == null ? '' : ` (${sub.score}/${a.maxScore})`}` : late ? 'Overdue' : 'Submitted')
      : pastDue ? 'Overdue' : 'Pending';
    return {
      title: a.title,
      subject: a.subjectName || '-',
      due: a.dueDate ? new Date(a.dueDate).toISOString().slice(0, 10) : '-',
      state,
      tone: sub && !late ? 'success' : overdue ? 'warning' : 'info'
    };
  });
  const pending = rows.filter((r) => r.state === 'Pending' || r.state === 'Overdue').length;
  const overdue = rows.filter((r) => r.state === 'Overdue').length;
  return makeResult({
    tool: 'self_assignments',
    affected: rows.length,
    summary: `${rows.length} assignment(s) for your class: ${pending} still to do${overdue ? `, ${overdue} overdue` : ''}.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Assignments', value: rows.length }, { label: 'To do', value: pending }, { label: 'Overdue', value: overdue }, { label: 'Submitted', value: rows.filter((r) => r.state === 'Submitted' || r.state.startsWith('Graded')).length }] },
      { type: 'table', title: 'Class assignments', columns: ['Assignment', 'Subject', 'Due', 'Status'], rows: rows.slice(0, MAX_ROWS).map((r) => [r.title, r.subject, r.due, r.state]) },
      { type: 'action', title: 'Open assignments', body: 'Submit work and read teacher feedback from the assignments page.', actions: [{ kind: 'link', label: 'My assignments', href: '/student/assignments' }] }
    ]
  });
}

async function myAssignments(ctx) {
  if (!ctx.admin || !(TEACHER_ROLES.has(ctx.role) || isDirector(ctx) || ctx.role === 'academics')) {
    return denied(ctx.role, 'my_assignments');
  }
  let query = { schoolId: ctx.schoolId, status: 'published' };
  if (TEACHER_ROLES.has(ctx.role)) {
    const scopes = await TeacherAssignment.find({ schoolId: ctx.schoolId, adminId: ctx.admin._id }).lean();
    const or = [{ assignedById: String(ctx.admin._id) }];
    scopes.forEach((scope) => {
      if (scope.assignmentType === 'subject' && scope.subjectId) {
        or.push({ subjectId: scope.subjectId, gradeLevel: scope.gradeLevel, section: scope.section || '' });
      }
    });
    query = { schoolId: ctx.schoolId, status: 'published', $or: or };
  }
  const assignments = await Assignment.find(query).sort({ dueDate: 1, createdAt: -1 }).limit(50).lean();
  if (!assignments.length) {
    return makeResult({ tool: 'my_assignments', summary: 'No assignments are assigned to you yet.' });
  }
  const ids = assignments.map((a) => a._id);
  const submissions = await AssignmentSubmission.find({ schoolId: ctx.schoolId, assignmentId: { $in: ids } })
    .select('assignmentId status')
    .lean();
  const stats = new Map();
  submissions.forEach((sub) => {
    const key = String(sub.assignmentId);
    const bucket = stats.get(key) || { submitted: 0, graded: 0 };
    bucket.submitted += 1;
    if (sub.status === 'graded') bucket.graded += 1;
    stats.set(key, bucket);
  });
  let totalUngraded = 0;
  const rows = assignments.map((a) => {
    const bucket = stats.get(String(a._id)) || { submitted: 0, graded: 0 };
    totalUngraded += Math.max(0, bucket.submitted - bucket.graded);
    return [
      a.title,
      a.subjectName || '-',
      `Grade ${a.gradeLevel || '-'}${a.section ? `-${a.section}` : ''}`,
      a.dueDate ? new Date(a.dueDate).toISOString().slice(0, 10) : '-',
      bucket.submitted,
      bucket.graded
    ];
  });
  return makeResult({
    tool: 'my_assignments',
    affected: assignments.length,
    summary: `${assignments.length} published assignment(s) in your scope; ${totalUngraded} submission(s) still need grading.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Assignments', value: assignments.length }, { label: 'Submissions', value: submissions.length }, { label: 'Needs grading', value: totalUngraded }] },
      { type: 'table', title: 'My assignments', columns: ['Assignment', 'Subject', 'Class', 'Due', 'Submitted', 'Graded'], rows: rows.slice(0, MAX_ROWS) },
      { type: 'action', title: 'Open assignments', body: 'Grade submissions and publish new work from the assignments workspace.', actions: [{ kind: 'link', label: 'Assignments', href: teachingLink(ctx, 'assignments', '/admin/assignments') }] }
    ]
  });
}

async function examsAwaitingMarks(ctx) {
  if (!ctx.admin || !(TEACHER_ROLES.has(ctx.role) || isDirector(ctx) || ctx.role === 'academics')) {
    return denied(ctx.role, 'exams_awaiting_marks');
  }
  let query = { schoolId: ctx.schoolId, status: { $in: ['closed', 'active'] }, includeInFinalMark: { $ne: false } };
  if (TEACHER_ROLES.has(ctx.role)) {
    const scopes = await TeacherAssignment.find({ schoolId: ctx.schoolId, adminId: ctx.admin._id }).lean();
    const subjectIds = scopes.filter((s) => s.assignmentType === 'subject' && s.subjectId).map((s) => s.subjectId);
    const or = [{ createdBy: ctx.admin._id }];
    if (subjectIds.length) or.push({ subjectId: { $in: subjectIds } });
    query = { ...query, $or: or };
  }
  const exams = await Exam.find(query).sort({ createdAt: -1 }).limit(25).lean();
  if (!exams.length) {
    return makeResult({ tool: 'exams_awaiting_marks', summary: 'No active or closed exams are waiting for mark entry in your scope.' });
  }
  const grades = [...new Set(exams.map((e) => e.gradeLevel))];
  const studentCounts = await Student.aggregate([
    { $match: { schoolId: ctx.schoolId, status: 'active', grade: { $in: grades } } },
    { $group: { _id: '$grade', count: { $sum: 1 } } }
  ]);
  const byGrade = new Map(studentCounts.map((row) => [Number(row._id), row.count]));
  const subjectNames = new Map();
  const subjectIds = exams.map((e) => e.subjectId).filter(Boolean);
  if (subjectIds.length) {
    const subjects = await Subject.find({ schoolId: ctx.schoolId, _id: { $in: subjectIds } }).select('name').lean();
    subjects.forEach((s) => subjectNames.set(String(s._id), s.name));
  }
  const rows = [];
  let missingTotal = 0;
  let noSubject = 0;
  for (const exam of exams) {
    if (!exam.subjectId) {
      noSubject += 1;
      rows.push([exam.title, `Grade ${exam.gradeLevel}`, '-', exam.status, 'Cannot auto-count (no subject)', `${byGrade.get(Number(exam.gradeLevel)) || 0} students`]);
      continue;
    }
    const expected = byGrade.get(Number(exam.gradeLevel)) || 0;
    const marked = await Mark.countDocuments({
      schoolId: ctx.schoolId,
      subjectId: exam.subjectId,
      semester: exam.semester || 1,
      academicYear: exam.academicYear || '',
      score: { $ne: null }
    });
    const gap = Math.max(0, expected - marked);
    if (!gap) continue;
    missingTotal += gap;
    rows.push([exam.title, `Grade ${exam.gradeLevel}`, subjectNames.get(String(exam.subjectId)) || 'Subject', exam.status, `${marked}/${expected}`, `${gap} missing`]);
  }
  if (!rows.length) {
    return makeResult({ tool: 'exams_awaiting_marks', summary: `All ${exams.length} recent exam(s) have marks recorded for every active student in the grade.` });
  }
  return makeResult({
    tool: 'exams_awaiting_marks',
    affected: rows.length,
    summary: `${rows.length} exam(s) still have marks missing${missingTotal ? `; about ${missingTotal} student mark(s) short` : ''}${noSubject ? `, and ${noSubject} exam(s) cannot count toward a final mark because no subject is set` : ''}.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Exams checked', value: exams.length }, { label: 'Awaiting marks', value: rows.length }, { label: 'Missing marks', value: missingTotal }, { label: 'No subject set', value: noSubject }] },
      { type: 'table', title: 'Mark entry gaps', columns: ['Exam', 'Grade', 'Subject', 'Status', 'Recorded', 'Gap'], rows: rows.slice(0, MAX_ROWS) },
      { type: 'action', title: 'Open results', body: 'Review exams and enter or approve results.', actions: [{ kind: 'link', label: 'Exam workspace', href: teachingLink(ctx, 'exams', '/admin/exams') }] }
    ]
  });
}

async function academicYearStatus(ctx) {
  if (!(isDirector(ctx) || ctx.role === 'academics') && !ctxCan(ctx, PERMISSIONS.ACADEMICS_STRUCTURE_VIEW)) {
    return denied(ctx.role, 'academic_year_status');
  }
  const year = await getCurrentAcademicYear(ctx.schoolId);
  if (!year) {
    return makeResult({
      tool: 'academic_year_status',
      summary: 'No current academic year is active. Student registration and year-end workflows are paused until one is configured.',
      blocks: [
        { type: 'insight', tone: 'warning', title: 'No active academic year', lines: ['Create and activate an academic year before registering students or running promotion.'] },
        { type: 'action', title: 'Configure the year', body: 'The academic structure workspace manages years, grades and promotion.', actions: [{ kind: 'link', label: 'Academic structure', href: '/academics/structure' }] }
      ]
    });
  }
  const [grades, students, subjects, staff, rules, teachers] = await Promise.all([
    configuredGrades(ctx.schoolId),
    Student.countDocuments({ schoolId: ctx.schoolId, status: 'active' }),
    Subject.countDocuments({ schoolId: ctx.schoolId }),
    Admin.countDocuments({ schoolId: ctx.schoolId, isActive: { $ne: false } }),
    PassRule.countDocuments({ schoolId: ctx.schoolId }),
    Admin.countDocuments({ schoolId: ctx.schoolId, isActive: { $ne: false }, role: { $in: ['homeroom_teacher', 'subject_teacher'] } })
  ]);
  const ruleGap = Math.max(0, grades.length - rules);
  const checks = [
    { label: 'Academic year active', ok: year.status === 'current' || year.status === 'ending' },
    { label: 'Students enrolled', ok: students > 0 },
    { label: 'Subjects configured', ok: subjects > 0 },
    { label: 'Teachers assigned', ok: teachers > 0 },
    { label: 'Pass rules for every grade', ok: ruleGap === 0 }
  ];
  const failing = checks.filter((c) => !c.ok);
  return makeResult({
    tool: 'academic_year_status',
    affected: students,
    summary: `${year.name} is ${year.status}${year.isCurrent ? ' (current)' : ''}, ${dash(year.startDate)} to ${dash(year.endDate)}. ${students} active students, ${grades.length} configured grades, ${subjects} subjects, ${staff} staff (${teachers} teachers), ${rules} pass rule(s)${ruleGap ? `; ${ruleGap} grade(s) use the default pass mark` : ''}.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Year', value: year.name }, { label: 'Status', value: year.status }, { label: 'Active students', value: students }, { label: 'Staff', value: staff }, { label: 'Pass rules', value: `${rules}/${grades.length}` }] },
      { type: 'table', title: 'Readiness checklist', columns: ['Check', 'Status'], rows: checks.map((c) => [c.label, c.ok ? 'Ready' : 'Needs attention']) },
      ...(failing.length ? [{ type: 'insight', tone: 'warning', title: 'Before year-end', lines: failing.map((c) => `${c.label}: needs attention.`) }] : [{ type: 'insight', tone: 'success', title: 'Ready', lines: ['The academic year has the expected structure in place.'] }]),
      { type: 'action', title: 'Open academic structure', body: 'Review years, grade scales and the year-end workflow.', actions: [{ kind: 'link', label: 'Academic structure', href: '/academics/structure' }] }
    ]
  });
}

async function promotionReadiness(ctx) {
  if (!(isDirector(ctx) || ctx.role === 'academics')) {
    return denied(ctx.role, 'promotion_readiness');
  }
  const year = await getCurrentAcademicYear(ctx.schoolId);
  if (!year) {
    return makeResult({
      tool: 'promotion_readiness',
      summary: 'Promotion cannot be previewed because no current academic year is active.',
      blocks: [{ type: 'insight', tone: 'warning', title: 'No current year', lines: ['Activate the current academic year before reviewing promotion.'] }]
    });
  }
  let preview;
  try {
    preview = await readinessFor({ schoolId: ctx.schoolId, sourceYear: year });
  } catch (err) {
    return makeResult({
      tool: 'promotion_readiness',
      summary: `The promotion preview could not be calculated: ${err.message}`,
      blocks: [{ type: 'insight', tone: 'warning', title: 'Preview unavailable', lines: [String(err.message || 'The server could not build the promotion plan.')] }]
    });
  }
  const c = preview.counts || {};
  const blockers = preview.blocking || [];
  return makeResult({
    tool: 'promotion_readiness',
    affected: c.total || 0,
    summary: `${year.name}: ${c.total || 0} students in the cohort. ${c.promoted || 0} ready to promote, ${c.retained || 0} to retain, ${c.graduated || 0} to graduate, ${c.requiringReview || 0} need review${c.grade10MissingStream ? `; ${c.grade10MissingStream} Grade 10 stream choice(s) missing` : ''}. ${preview.ready ? 'The plan is ready.' : 'Resolve the blockers before finalizing.'}`,
    blocks: [
      { type: 'stats', items: [{ label: 'Cohort', value: c.total || 0 }, { label: 'Promote', value: c.promoted || 0 }, { label: 'Retain', value: c.retained || 0 }, { label: 'Graduate', value: c.graduated || 0 }, { label: 'Need review', value: c.requiringReview || 0 }] },
      ...(blockers.length ? [{
        type: 'table',
        title: 'Blocking issues',
        columns: ['Student', 'ID', 'Issue'],
        rows: blockers.slice(0, MAX_ROWS).map((b) => [b.studentName || '-', b.studentId || '-', (b.issues || []).join('; ') || 'Review required'])
      }] : [{ type: 'insight', tone: 'success', title: 'No blockers', lines: ['Every student in the cohort has a complete, valid promotion outcome.'] }]),
      { type: 'action', title: 'Open year-end review', body: 'Preview, adjust Grade 10 streams and finalize promotion.', actions: [{ kind: 'link', label: 'Promotion workspace', href: '/academics/structure' }] }
    ]
  });
}

function applicantMissing(row) {
  const missing = [];
  if (!row.studentInfo || !row.studentInfo.faydaIdPath) missing.push('ID document');
  if (!row.studentInfo || !row.studentInfo.photoPath) missing.push('photo');
  if (!row.studentInfo || !row.studentInfo.previousReportCardPath) missing.push('previous report card');
  if (row.payment && row.payment.required !== false && !row.payment.verified) missing.push('payment not verified');
  (row.outstandingRequirements || []).forEach((item) => {
    if (!missing.includes(item)) missing.push(item);
  });
  return missing;
}

async function pendingApplications(ctx) {
  if (!(isDirector(ctx) || ctx.role === 'registrar')) {
    return denied(ctx.role, 'pending_applications');
  }
  const actionable = ['pending', 'under_review', 'additional_info_required'];
  const [counts, docs] = await Promise.all([
    Registration.aggregate([
      { $match: { schoolId: ctx.schoolId } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    Registration.find({ schoolId: ctx.schoolId, status: { $in: actionable } })
      .sort({ submittedAt: 1, createdAt: 1 })
      .limit(200)
      .select('studentInfo.fullName studentInfo.faydaIdPath studentInfo.photoPath studentInfo.previousReportCardPath applicationNumber grade section stream status submittedAt outstandingRequirements payment.required payment.verified')
      .lean()
  ]);
  const byStatus = new Map(counts.map((row) => [row._id, row.count]));
  const total = [...byStatus.values()].reduce((a, b) => a + b, 0);
  const incomplete = byStatus.get('incomplete') || 0;
  const approved = byStatus.get('approved') || 0;
  const rejected = byStatus.get('rejected') || 0;
  const rows = docs.map((doc) => {
    const missing = applicantMissing(doc);
    return [
      (doc.studentInfo && doc.studentInfo.fullName) || 'Unnamed applicant',
      doc.applicationNumber || '-',
      `Grade ${doc.grade || '-'}${doc.section ? `-${doc.section}` : ''}`,
      String(doc.status || '').replace(/_/g, ' '),
      doc.submittedAt ? new Date(doc.submittedAt).toISOString().slice(0, 10) : 'Not submitted',
      missing.length ? missing.join(', ') : 'None'
    ];
  });
  if (!docs.length) {
    return makeResult({
      tool: 'pending_applications',
      summary: `No applications are waiting for review. ${approved} approved and ${rejected} rejected on file${incomplete ? `; ${incomplete} draft application(s) not submitted` : ''}.`,
      blocks: [{ type: 'stats', items: [{ label: 'Total', value: total }, { label: 'Pending review', value: 0 }, { label: 'Approved', value: approved }, { label: 'Drafts', value: incomplete }] }]
    });
  }
  const missingDocs = docs.filter((doc) => applicantMissing(doc).length > 0).length;
  return makeResult({
    tool: 'pending_applications',
    affected: docs.length,
    summary: `${docs.length} application(s) awaiting review${missingDocs ? `, ${missingDocs} with missing or unverified documents` : ''}. ${approved} approved and ${rejected} rejected on file${incomplete ? `; ${incomplete} draft(s) not submitted` : ''}.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Total', value: total }, { label: 'Pending review', value: docs.length }, { label: 'Needs documents', value: missingDocs }, { label: 'Approved', value: approved }] },
      { type: 'table', title: 'Applications in the queue', columns: ['Applicant', 'Application', 'Grade', 'Status', 'Submitted', 'Missing'], rows: rows.slice(0, MAX_ROWS) },
      { type: 'action', title: 'Open admissions', body: 'Review documents, verify payment and approve applications.', actions: [{ kind: 'link', label: 'Admissions', href: '/registrar/admissions' }] }
    ]
  });
}

async function staffDirectory(ctx) {
  if (!(isDirector(ctx) || ctx.role === 'academics' || ctx.role === 'registrar') && !ctxCan(ctx, PERMISSIONS.TEACHERS_VIEW)) {
    return denied(ctx.role, 'staff_directory');
  }
  const staff = await Admin.find({ schoolId: ctx.schoolId, isActive: { $ne: false } })
    .select('fullName role department email phone')
    .sort({ fullName: 1 })
    .limit(200)
    .lean();
  if (!staff.length) return makeResult({ tool: 'staff_directory', summary: 'No active staff records were found.' });
  const ids = staff.map((row) => row._id);
  const assignments = await TeacherAssignment.find({ schoolId: ctx.schoolId, adminId: { $in: ids } })
    .select('adminId assignmentType subjectId gradeLevel section')
    .lean();
  const subjects = await Subject.find({ schoolId: ctx.schoolId }).select('name').lean();
  const subjectName = new Map(subjects.map((s) => [String(s._id), s.name]));
  const scopes = new Map();
  assignments.forEach((row) => {
    const key = String(row.adminId);
    const list = scopes.get(key) || [];
    if (row.assignmentType === 'homeroom') {
      list.push(`Homeroom Grade ${row.gradeLevel}${row.section ? `-${row.section}` : ''}`);
    } else if (row.subjectId) {
      list.push(`${subjectName.get(String(row.subjectId)) || 'Subject'} (G${row.gradeLevel}${row.section ? `-${row.section}` : ''})`);
    }
    scopes.set(key, list);
  });
  const canSeeContact = isDirector(ctx) || ctx.role === 'academics';
  return makeResult({
    tool: 'staff_directory',
    affected: staff.length,
    summary: `${staff.length} active staff member(s). ${staff.filter((s) => ['admin', 'academics', 'registrar'].includes(s.role)).length} in leadership and administration, ${staff.filter((s) => TEACHER_ROLES.has(s.role)).length} teachers.`,
    blocks: [
      {
        type: 'table',
        title: 'Staff directory',
        columns: canSeeContact ? ['Name', 'Role', 'Department', 'Subjects / class', 'Contact'] : ['Name', 'Role', 'Department', 'Subjects / class'],
        rows: staff.slice(0, MAX_ROWS).map((s) => {
          const base = [s.fullName || '-', roleLabel(s.role), s.department || '-', (scopes.get(String(s._id)) || []).join(', ') || '-'];
          return canSeeContact ? base.concat([s.email || s.phone || '-']) : base;
        })
      }
    ]
  });
}

async function upcomingEvents(ctx) {
  const today = DATE_ONLY();
  const end = new Date(Date.now() + 60 * 86400000).toISOString().slice(0, 10);
  let query = { schoolId: ctx.schoolId, status: 'published', date: { $gte: today, $lte: end } };
  if (ctx.portal === 'student') {
    query = { $and: [query, studentAudienceQuery(ctx.student)] };
  }
  let events = await SchoolEvent.find(query).sort({ date: 1, time: 1 }).limit(80).lean();
  if (ctx.portal === 'admin' && ctx.admin) {
    events = events.filter((event) => staffMatchesAudience(event, ctx.admin));
  }
  if (!events.length) {
    return makeResult({ tool: 'upcoming_events', summary: 'No published events are scheduled for the next 60 days.' });
  }
  return makeResult({
    tool: 'upcoming_events',
    affected: events.length,
    summary: `${events.length} published event(s) in the next 60 days. Next: ${events[0].title} on ${events[0].date}${events[0].time ? ` at ${events[0].time}` : ''}.`,
    blocks: [
      { type: 'table', title: 'Upcoming events', columns: ['Date', 'Time', 'Event', 'Category', 'Location'], rows: events.slice(0, MAX_ROWS).map((e) => [e.date, e.allDay ? 'All day' : (e.time || '-'), e.title, categoryMeta(e.category).label, e.location || '-']) },
      { type: 'action', title: 'Open events', body: ctx.portal === 'student' ? 'See event details and register where open.' : 'Manage the school calendar and event registrations.', actions: [{ kind: 'link', label: 'Events', href: ctx.portal === 'student' ? '/student/calendar' : '/admin/events' }] }
    ]
  });
}

async function homeroomStudents(ctx) {
  const assignment = await TeacherAssignment.findOne({ schoolId: ctx.schoolId, adminId: ctx.admin._id, assignmentType: 'homeroom' }).lean();
  if (!assignment) return null;
  const query = { schoolId: ctx.schoolId, status: 'active', grade: assignment.gradeLevel };
  if (assignment.section) query.section = assignment.section;
  return Student.find(query).select('studentId firstName lastName grade section').limit(200).lean();
}

async function leaveRequests(ctx) {
  if (ctx.portal === 'student') {
    const requests = await AbsenceRequest.find({ schoolId: ctx.schoolId, studentId: ctx.student.studentId })
      .sort({ createdAt: -1 }).limit(15).lean();
    if (!requests.length) {
      return makeResult({ tool: 'leave_requests', summary: 'You have not submitted any leave or absence requests.', blocks: [{ type: 'action', title: 'Request leave', body: 'Submit a leave permission or absence explanation from your student workspace.', actions: [{ kind: 'link', label: 'New request', href: '/student/leave' }] }] });
    }
    const pending = requests.filter((r) => ['pending', 'pending_approval'].includes(r.status)).length;
    return makeResult({
      tool: 'leave_requests',
      affected: requests.length,
      summary: `${requests.length} recent request(s): ${pending} pending, ${requests.filter((r) => r.status === 'approved').length} approved, ${requests.filter((r) => r.status === 'rejected').length} rejected.`,
      blocks: [
        { type: 'stats', items: [{ label: 'Requests', value: requests.length }, { label: 'Pending', value: pending }, { label: 'Approved', value: requests.filter((r) => r.status === 'approved').length }, { label: 'Rejected', value: requests.filter((r) => r.status === 'rejected').length }] },
        { type: 'table', title: 'My leave and absence requests', columns: ['Type', 'Dates', 'Status', 'Submitted'], rows: requests.slice(0, MAX_ROWS).map((r) => [String(r.requestType || r.type || '').replace(/_/g, ' '), r.fromDate && r.toDate ? `${r.fromDate} to ${r.toDate}` : (r.dates || []).join(', '), String(r.status || '').replace(/_/g, ' '), r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : '-']) },
        { type: 'action', title: 'Request leave', body: 'Submit a new leave permission or explain an absence.', actions: [{ kind: 'link', label: 'New request', href: '/student/leave' }] }
      ]
    });
  }

  if (!ctx.admin) return denied(ctx.role, 'leave_requests');
  const own = await AbsenceRequest.find({ schoolId: ctx.schoolId, staffRequesterId: String(ctx.admin._id) })
    .sort({ createdAt: -1 }).limit(20).lean();
  let queue = [];
  const canApprove = ['homeroom_teacher', 'academics', 'admin', 'director'].includes(ctx.role);
  if (canApprove) {
    const pending = await AbsenceRequest.find({ schoolId: ctx.schoolId, approverRoles: ctx.role, status: { $in: ['pending', 'pending_approval'] } })
      .sort({ createdAt: 1 }).limit(200).lean();
    if (ctx.role === 'homeroom_teacher') {
      const roster = await homeroomStudents(ctx);
      if (roster) {
        const allowed = new Set(roster.map((s) => s.studentId));
        queue = pending.filter((r) => r.studentId && allowed.has(r.studentId));
      }
    } else {
      queue = pending.filter((r) => !(r.staffRequesterId && r.staffRequesterId === String(ctx.admin._id)));
    }
  }
  const studentIds = [...new Set([...own, ...queue].map((r) => r.studentId).filter(Boolean))];
  const students = studentIds.length
    ? await Student.find({ schoolId: ctx.schoolId, studentId: { $in: studentIds } }).select('studentId firstName lastName grade section').lean()
    : [];
  const studentMap = new Map(students.map((s) => [s.studentId, s]));
  const describe = (r) => {
    const student = studentMap.get(r.studentId);
    return student ? nameOf(student) : (r.requestedByName || 'Staff member');
  };
  const rows = queue.slice(0, MAX_ROWS).map((r) => {
    const student = studentMap.get(r.studentId);
    return [
      describe(r),
      student ? `Grade ${student.grade}${student.section ? `-${student.section}` : ''}` : 'Staff',
      String(r.requestType || r.type || '').replace(/_/g, ' '),
      r.fromDate && r.toDate ? `${r.fromDate} to ${r.toDate}` : (r.dates || []).join(', '),
      String(r.status || '').replace(/_/g, ' '),
      r.createdAt ? new Date(r.createdAt).toISOString().slice(0, 10) : '-'
    ];
  });
  const summary = canApprove
    ? `${queue.length} request(s) waiting for your decision${canApprove ? `; ${own.length} of your own recent request(s)` : ''}.`
    : `You have ${own.length} recent leave request(s). Your role does not decide leave approvals.`;
  return makeResult({
    tool: 'leave_requests',
    affected: queue.length + own.length,
    summary,
    blocks: [
      { type: 'stats', items: [{ label: 'Awaiting your decision', value: queue.length }, { label: 'My recent requests', value: own.length }] },
      ...(queue.length ? [{ type: 'table', title: 'Leave and absence queue', columns: ['Requester', 'Class', 'Type', 'Dates', 'Status', 'Raised'], rows }] : [{ type: 'insight', tone: 'success', title: 'Queue clear', lines: ['No leave requests are waiting for your decision.'] }]),
      ...(own.length ? [{ type: 'table', title: 'My recent requests', columns: ['Type', 'Dates', 'Status'], rows: own.slice(0, 10).map((r) => [String(r.requestType || r.type || '').replace(/_/g, ' '), r.fromDate && r.toDate ? `${r.fromDate} to ${r.toDate}` : (r.dates || []).join(', '), String(r.status || '').replace(/_/g, ' ')]) }] : []),
      { type: 'action', title: 'Open absence management', body: 'Review the full queue and decide requests.', actions: [{ kind: 'link', label: 'Absence management', href: staffAbsencePath(ctx.role) }] }
    ]
  });
}

async function schoolReport(ctx) {
  if (!isDirector(ctx)) return denied(ctx.role, 'school_report');
  const today = DATE_ONLY();
  const soon = new Date(Date.now() + 30 * 86400000).toISOString().slice(0, 10);
  const [analytics, pendingApplicationsCount, pendingLeaves, pendingTransfers, upcomingEventsCount, draftApplications] = await Promise.all([
    buildSchoolAnalytics(ctx.schoolId, { topLimit: 5, moverLimit: 0 }),
    Registration.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'under_review', 'additional_info_required'] } }),
    AbsenceRequest.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'pending_approval'] } }),
    TransferRequest.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'released'] } }),
    SchoolEvent.countDocuments({ schoolId: ctx.schoolId, status: 'published', date: { $gte: today, $lte: soon } }),
    Registration.countDocuments({ schoolId: ctx.schoolId, status: 'incomplete' })
  ]);
  const performance = analytics.performance || {};
  const attendance = analytics.attendance || {};
  const totals = analytics.totals || {};
  const weakest = (analytics.subjects || []).filter((s) => s.average != null).slice(0, 5);
  const failingGrades = (analytics.grades || []).filter((g) => g.failedStudents > 0).sort((a, b) => b.failedStudents - a.failedStudents).slice(0, 5);
  const pendingOps = pendingApplicationsCount + pendingLeaves + pendingTransfers;
  return makeResult({
    tool: 'school_report',
    affected: totals.activeStudents || 0,
    summary: [
      `School report for ${analytics.year || 'the current year'}: ${totals.activeStudents || 0} active students (${totals.evaluatedStudents || 0} with marks), school average ${performance.schoolAverage == null ? 'not available' : `${performance.schoolAverage}%`}, pass rate ${performance.passRate == null ? 'not available' : `${performance.passRate}%`}.`,
      `Attendance over the last ${attendance.windowDays || 90} days: ${attendance.schoolRate == null ? 'not enough records' : `${attendance.schoolRate}%`}. ${performance.failed ? performance.failed.count : 0} student(s) below their grade pass mark.`,
      `Pending work: ${pendingApplicationsCount} application(s), ${pendingLeaves} leave request(s), ${pendingTransfers} transfer(s); ${upcomingEventsCount} event(s) in the next 30 days.`
    ].join('\n'),
    blocks: [
      { type: 'stats', items: [{ label: 'Active students', value: totals.activeStudents || 0 }, { label: 'School average', value: performance.schoolAverage == null ? '-' : `${performance.schoolAverage}%` }, { label: 'Pass rate', value: performance.passRate == null ? '-' : `${performance.passRate}%` }, { label: 'Attendance', value: attendance.schoolRate == null ? '-' : `${attendance.schoolRate}%` }, { label: 'Below pass mark', value: performance.failed ? performance.failed.count : 0 }] },
      ...(analytics.grades && analytics.grades.length ? [{ type: 'table', title: 'Performance by grade', columns: ['Grade', 'Students', 'Evaluated', 'Average', 'Pass rate', 'Below pass'], rows: analytics.grades.map((g) => [g.grade, g.totalStudents, g.evaluatedStudents, g.average == null ? '-' : `${g.average}%`, g.passRate == null ? '-' : `${g.passRate}%`, g.failedStudents]) }] : []),
      ...(weakest.length ? [{ type: 'table', title: 'Weakest subjects', columns: ['Subject', 'Average', 'Pass rate', 'Graded'], rows: weakest.map((s) => [s.name, s.average == null ? '-' : `${s.average}%`, s.passRate == null ? '-' : `${s.passRate}%`, s.gradedCount]) }] : []),
      { type: 'insight', tone: pendingOps || failingGrades.length ? 'warning' : 'success', title: 'Operational picture', lines: [
        pendingOps ? `${pendingOps} item(s) need a decision: ${pendingApplicationsCount} admissions, ${pendingLeaves} leave, ${pendingTransfers} transfers.` : 'No admissions, leave or transfer decisions are waiting.',
        draftApplications ? `${draftApplications} draft application(s) have not been submitted.` : 'No unsubmitted application drafts.',
        failingGrades.length ? `Grades with students below the pass mark: ${failingGrades.map((g) => `Grade ${g.grade} (${g.failedStudents})`).join(', ')}.` : 'No grade currently has a student below the pass mark.'
      ] },
      { type: 'action', title: 'Open the full report', body: 'The analytics report has the complete breakdown and exports.', actions: [{ kind: 'link', label: 'Analytics report', href: '/admin/analytics-report' }, { kind: 'link', label: 'Export centre', href: '/admin/export' }] }
    ]
  });
}

const tools = {
  self_timetable: selfTimetable,
  self_assignments: selfAssignments,
  self_report_card: async (ctx) => {
    const cards = await transcriptFor(ctx.schoolId, ctx.student.studentId);
    if (!cards.length) {
      return makeResult({
        tool: 'self_report_card',
        summary: 'No published report card is available yet.',
        blocks: [{ type: 'insight', tone: 'info', title: 'No published report card', lines: ['Your school has not published a report card for you yet.'] }]
      });
    }
    const latest = cards[cards.length - 1];
    return makeResult({
      tool: 'self_report_card',
      affected: cards.length,
      summary: `${cards.length} published report card(s). Latest: ${latest.academicYear || 'current year'}, overall average ${latest.overallAverage == null ? 'not available' : `${latest.overallAverage}%`}, result ${latest.result || 'not recorded'}, rank ${latest.rank == null ? 'not recorded' : latest.rank}.`,
      blocks: [
        { type: 'stats', items: [{ label: 'Published cards', value: cards.length }, { label: 'Overall average', value: latest.overallAverage == null ? '-' : `${latest.overallAverage}%` }, { label: 'Result', value: latest.result || '-' }, { label: 'Rank', value: latest.rank == null ? '-' : latest.rank }] },
        ...(latest.subjects && latest.subjects.length ? [{ type: 'table', title: `Published subjects - ${latest.academicYear || 'current year'}`, columns: ['Subject', 'Sem 1', 'Sem 2', 'Average', 'Pass mark'], rows: latest.subjects.map((s) => [s.name, s.sem1 == null ? '-' : s.sem1, s.sem2 == null ? '-' : s.sem2, s.average == null ? '-' : `${s.average}%`, s.passMark == null ? '-' : s.passMark]) }] : []),
        { type: 'action', title: 'Open report card', body: 'View or download the published report card.', actions: [{ kind: 'link', label: 'My report card', href: '/student/report-card' }] }
      ]
    });
  },
  my_timetable: myTimetable,
  my_assignments: myAssignments,
  exams_awaiting_marks: examsAwaitingMarks,
  academic_year_status: academicYearStatus,
  promotion_readiness: promotionReadiness,
  pending_applications: pendingApplications,
  staff_directory: staffDirectory,
  upcoming_events: upcomingEvents,
  leave_requests: leaveRequests,
  school_report: schoolReport
};

const EXTRA_AVAILABLE = [
  { tool: 'self_timetable', roles: ['student'], label: 'My timetable', prompt: 'Show my timetable.' },
  { tool: 'self_assignments', roles: ['student'], label: 'My assignments', prompt: 'What assignments do I still need to do?' },
  { tool: 'self_report_card', roles: ['student'], label: 'My report card', prompt: 'Show my published report card.' },
  { tool: 'my_timetable', roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'], label: 'My schedule', prompt: 'Show my teaching timetable.' },
  { tool: 'my_assignments', roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'], label: 'Assignments to grade', prompt: 'Which of my assignments still need grading?' },
  { tool: 'exams_awaiting_marks', roles: ['homeroom_teacher', 'subject_teacher', 'academics', 'admin', 'director'], label: 'Exams awaiting marks', prompt: 'Which exams are still awaiting marks?' },
  { tool: 'academic_year_status', roles: ['academics', 'admin', 'director'], label: 'Academic year status', prompt: 'What is the status of the current academic year?' },
  { tool: 'promotion_readiness', roles: ['academics', 'admin', 'director'], label: 'Promotion readiness', prompt: 'Are we ready to promote students this year?' },
  { tool: 'pending_applications', roles: ['registrar', 'admin', 'director'], label: 'Applications to review', prompt: 'Show the applications waiting for review and their missing documents.' },
  { tool: 'staff_directory', roles: ['academics', 'registrar', 'admin', 'director'], label: 'Staff directory', prompt: 'Show me the staff directory.' },
  { tool: 'upcoming_events', roles: ['student', 'homeroom_teacher', 'subject_teacher', 'academics', 'registrar', 'cafeteria_manager', 'admin', 'director'], label: 'Upcoming events', prompt: 'What events are coming up at school?' },
  { tool: 'leave_requests', roles: ['student', 'homeroom_teacher', 'academics', 'admin', 'director'], label: 'Leave requests', prompt: 'Show my leave requests and what still needs approval.' },
  { tool: 'school_report', roles: ['admin', 'director'], label: 'Complete school report', prompt: 'Give me a complete school performance and operations report.' }
];

module.exports = { tools, EXTRA_AVAILABLE };
