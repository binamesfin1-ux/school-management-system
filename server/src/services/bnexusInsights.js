const {
  Student, Attendance, Assignment, AssignmentSubmission, TimetableEntry,
  TeacherAssignment, Registration, AbsenceRequest, TransferRequest,
  SchoolEvent, Exam, PassRule, Subject, ReportCard
} = require('../models');
const { getCurrentAcademicYear, configuredGrades } = require('./academicYear');
const { studentAudienceQuery, staffMatchesAudience } = require('./events');
const { staffAbsencePath } = require('../utils/staffWorkspace');

const CACHE_TTL_MS = 2 * 60 * 1000;
const cache = new Map();
const TEACHER_ROLES = new Set(['homeroom_teacher', 'subject_teacher']);
const DIRECTOR_ROLES = new Set(['admin', 'director']);

function round1(value) {
  return value === null || value === undefined || !Number.isFinite(Number(value))
    ? null
    : Math.round(Number(value) * 10) / 10;
}

function today() {
  return new Date().toISOString().slice(0, 10);
}

function dateAfter(days) {
  return new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
}

function cacheKey(ctx) {
  return `${ctx.schoolId}:${ctx.identity.id}:${ctx.role}`;
}

function cleanCache() {
  const now = Date.now();
  for (const [key, value] of cache) {
    if (now - value.createdAt > CACHE_TTL_MS) cache.delete(key);
  }
  if (cache.size > 300) {
    const oldest = [...cache.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    oldest.slice(0, cache.size - 300).forEach(([key]) => cache.delete(key));
  }
}

function item(id, tone, title, body, prompt, href) {
  return { id, tone, title, body, prompt, href };
}

async function attendanceInsight(ctx, studentId) {
  const since = dateAfter(-30);
  const rows = await Attendance.aggregate([
    { $match: { schoolId: ctx.schoolId, studentId, date: { $gte: since } } },
    { $group: { _id: '$status', count: { $sum: 1 } } }
  ]);
  const totals = {};
  rows.forEach((row) => { totals[row._id] = row.count; });
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  if (!total) return null;
  const rate = round1(((total - (totals.absent || 0)) / total) * 100);
  return item(
    'self-attendance',
    rate < 85 ? 'warning' : 'success',
    'Attendance, last 30 days',
    `${rate}% across ${total} recorded day(s), with ${totals.absent || 0} absence(s) and ${totals.late || 0} late arrival(s) in the last 30 days.`,
    'Show my attendance and absences.',
    '/student/attendance'
  );
}

async function selfAssignmentsInsight(ctx) {
  const s = ctx.student;
  const assignments = await Assignment.find({ schoolId: ctx.schoolId, status: 'published', gradeLevel: s.grade })
    .sort({ dueDate: 1 }).limit(60).lean();
  const relevant = assignments.filter((a) =>
    (!a.section || String(a.section) === String(s.section)) &&
    (!a.stream || !s.stream || String(a.stream) === String(s.stream))
  );
  if (!relevant.length) return null;
  const submissions = await AssignmentSubmission.find({
    schoolId: ctx.schoolId,
    studentId: s.studentId,
    assignmentId: { $in: relevant.map((a) => a._id) }
  }).select('assignmentId').lean();
  const submitted = new Set(submissions.map((row) => String(row.assignmentId)));
  const now = Date.now();
  const pending = relevant.filter((a) => !submitted.has(String(a._id)));
  const overdue = pending.filter((a) => a.dueDate && new Date(a.dueDate).getTime() < now);
  const dueSoon = pending.filter((a) => a.dueDate && new Date(a.dueDate).getTime() >= now && new Date(a.dueDate).getTime() <= now + 7 * 86400000);
  if (!pending.length) {
    return item('self-assignments', 'success', 'Assignments are up to date', `All ${relevant.length} published assignment(s) have been submitted.`, 'What assignments do I still need to do?', '/student/assignments');
  }
  const bits = [];
  if (overdue.length) bits.push(`${overdue.length} overdue`);
  if (dueSoon.length) bits.push(`${dueSoon.length} due in the next 7 days`);
  if (!bits.length) bits.push(`${pending.length} still to do`);
  return item(
    'self-assignments',
    overdue.length ? 'warning' : 'info',
    'Assignments need attention',
    `${bits.join(' and ')}. Next: ${pending[0].title}${pending[0].dueDate ? ` (due ${new Date(pending[0].dueDate).toISOString().slice(0, 10)})` : ''}.`,
    'What assignments do I still need to do?',
    '/student/assignments'
  );
}

async function reportCardInsight(ctx) {
  const card = await ReportCard.findOne({ schoolId: ctx.schoolId, studentId: ctx.student.studentId, status: 'published' })
    .sort({ academicYear: -1 }).lean();
  if (!card) return null;
  return item(
    'self-report-card',
    'info',
    'Report card published',
    `${card.academicYear || 'Current year'} report card is available: overall average ${card.overallAverage == null ? 'not recorded' : `${card.overallAverage}%`}, result ${card.result || 'not recorded'}.`,
    'Show my published report card.',
    '/student/report-card'
  );
}

async function eventsInsight(ctx) {
  const from = today();
  const to = dateAfter(21);
  let query = { schoolId: ctx.schoolId, status: 'published', date: { $gte: from, $lte: to } };
  if (ctx.portal === 'student') query = { $and: [query, studentAudienceQuery(ctx.student)] };
  let events = await SchoolEvent.find(query).sort({ date: 1, time: 1 }).limit(20).lean();
  if (ctx.portal === 'admin' && ctx.admin) events = events.filter((event) => staffMatchesAudience(event, ctx.admin));
  if (!events.length) return null;
  const next = events[0];
  return item(
    'upcoming-events',
    'info',
    'Coming up at school',
    `${events.length} published event(s) in the next 3 weeks. Next: ${next.title} on ${next.date}${next.time ? ` at ${next.time}` : ''}.`,
    'What events are coming up at school?',
    ctx.portal === 'student' ? '/student/calendar' : (TEACHER_ROLES.has(ctx.role) ? '/teacher/events' : '/admin/events')
  );
}

async function teacherInsights(ctx) {
  const items = [];
  const year = await getCurrentAcademicYear(ctx.schoolId);
  const slotQuery = { schoolId: ctx.schoolId, teacherId: ctx.admin._id };
  if (year) slotQuery.$or = [{ academicYearId: year._id }, { academicYearId: null }];
  const slots = await TimetableEntry.find(slotQuery).limit(60).lean();
  const day = ((new Date().getDay() + 6) % 7) + 1;
  const todays = slots.filter((slot) => Number(slot.day) === day);
  if (todays.length) {
    items.push(item(
      'today-lessons',
      'info',
      'Your lessons today',
      `${todays.length} lesson(s) today: ${todays.slice(0, 3).map((slot) => `Grade ${slot.gradeLevel}${slot.section ? `-${slot.section}` : ''} ${slot.subjectName || 'lesson'}${slot.startTime ? ` at ${slot.startTime}` : ''}`).join(', ')}.`,
      'Show my teaching timetable.',
      '/teacher/my-schedule'
    ));
  }
  const scopes = await TeacherAssignment.find({ schoolId: ctx.schoolId, adminId: ctx.admin._id }).lean();
  const or = [{ assignedById: String(ctx.admin._id) }];
  scopes.forEach((scope) => {
    if (scope.assignmentType === 'subject' && scope.subjectId) {
      or.push({ subjectId: scope.subjectId, gradeLevel: scope.gradeLevel, section: scope.section || '' });
    }
  });
  const assignments = await Assignment.find({ schoolId: ctx.schoolId, status: 'published', $or: or }).select('_id').lean();
  if (assignments.length) {
    const ungraded = await AssignmentSubmission.countDocuments({
      schoolId: ctx.schoolId,
      assignmentId: { $in: assignments.map((a) => a._id) },
      status: 'submitted'
    });
    if (ungraded) {
      items.push(item(
        'assignments-to-grade',
        'warning',
        'Submissions need grading',
        `${ungraded} submission(s) across ${assignments.length} assignment(s) are waiting for a grade.`,
        'Which of my assignments still need grading?',
        '/teacher/assignments'
      ));
    }
  }
  if (ctx.role === 'homeroom_teacher') {
    const roster = await TeacherAssignment.findOne({ schoolId: ctx.schoolId, adminId: ctx.admin._id, assignmentType: 'homeroom' }).lean();
    if (roster) {
      const query = { schoolId: ctx.schoolId, status: 'active', grade: roster.gradeLevel };
      if (roster.section) query.section = roster.section;
      const count = await Student.countDocuments(query);
      items.push(item(
        'homeroom-roster',
        'info',
        'Your homeroom',
        `Grade ${roster.gradeLevel}${roster.section ? `-${roster.section}` : ''} has ${count} active student(s).`,
        'Give me an overview of my class.',
        '/teacher/class-list'
      ));
    }
  }
  return items;
}

async function registrarInsights(ctx) {
  const items = [];
  const [pending, missing, drafts] = await Promise.all([
    Registration.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'under_review', 'additional_info_required'] } }),
    Registration.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'under_review', 'additional_info_required'] }, outstandingRequirements: { $exists: true, $ne: [] } }),
    Registration.countDocuments({ schoolId: ctx.schoolId, status: 'incomplete' })
  ]);
  if (pending) {
    items.push(item(
      'pending-applications',
      missing ? 'warning' : 'info',
      'Applications awaiting review',
      `${pending} application(s) need a decision${missing ? `; ${missing} have outstanding requirements` : ''}.`,
      'Show the applications waiting for review and their missing documents.',
      '/registrar/admissions'
    ));
  }
  if (drafts) {
    items.push(item(
      'draft-applications',
      'info',
      'Unsubmitted applications',
      `${drafts} draft application(s) have not been submitted yet.`,
      'Show the applications waiting for review.',
      '/registrar/admissions'
    ));
  }
  return items;
}

async function academicInsights(ctx) {
  const items = [];
  const year = await getCurrentAcademicYear(ctx.schoolId);
  if (!year) {
    items.push(item('academic-year', 'warning', 'No active academic year', 'Registration and year-end promotion are paused until a current academic year is configured.', 'What is the status of the current academic year?', '/academics/structure'));
    return items;
  }
  const [grades, rules, subjects, closedExams, noSubjectExams, pendingLeaves] = await Promise.all([
    configuredGrades(ctx.schoolId),
    PassRule.countDocuments({ schoolId: ctx.schoolId }),
    Subject.countDocuments({ schoolId: ctx.schoolId }),
    Exam.countDocuments({ schoolId: ctx.schoolId, status: 'closed' }),
    Exam.countDocuments({ schoolId: ctx.schoolId, status: 'closed', includeInFinalMark: { $ne: false }, subjectId: null }),
    AbsenceRequest.countDocuments({ schoolId: ctx.schoolId, approverRoles: ctx.role, status: { $in: ['pending', 'pending_approval'] } })
  ]);
  items.push(item(
    'academic-year',
    rules < grades.length || !subjects ? 'warning' : 'info',
    `${year.name} is ${year.status}`,
    `${grades.length} configured grade(s), ${subjects} subject(s), ${rules} pass rule(s)${rules < grades.length ? `; ${grades.length - rules} grade(s) still use the default pass mark` : ''}.`,
    'What is the status of the current academic year?',
    '/academics/structure'
  ));
  if (closedExams) {
    items.push(item(
      'exam-marks',
      noSubjectExams ? 'warning' : 'info',
      'Closed exams and marks',
      `${closedExams} closed exam(s)${noSubjectExams ? `, ${noSubjectExams} cannot count toward a final mark because no subject is set` : ''}.`,
      'Which exams are still awaiting marks?',
      '/academics/exams'
    ));
  }
  if (pendingLeaves) {
    items.push(item(
      'leave-queue',
      'warning',
      'Leave requests waiting',
      `${pendingLeaves} leave request(s) are waiting for the academic office.`,
      'Show the leave requests waiting for approval.',
      '/academics/absence'
    ));
  }
  return items;
}

async function directorInsights(ctx) {
  const items = [];
  const [year, students, applications, leaves, transfers] = await Promise.all([
    getCurrentAcademicYear(ctx.schoolId),
    Student.countDocuments({ schoolId: ctx.schoolId, status: 'active' }),
    Registration.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'under_review', 'additional_info_required'] } }),
    AbsenceRequest.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'pending_approval'] } }),
    TransferRequest.countDocuments({ schoolId: ctx.schoolId, status: { $in: ['pending', 'released'] } })
  ]);
  if (!year) {
    items.push(item('academic-year', 'warning', 'No active academic year', 'The school has no current academic year, so registration and year-end workflows are paused.', 'What is the status of the current academic year?', '/academics/structure'));
  } else {
    items.push(item(
      'school-pulse',
      'info',
      `${year.name} at a glance`,
      `${students} active student(s). ${applications} admission application(s), ${leaves} leave request(s) and ${transfers} transfer record(s) need attention.`,
      'Give me a complete school performance and operations report.',
      '/admin/analytics-report'
    ));
  }
  if (applications) {
    items.push(item('pending-applications', 'warning', 'Admissions queue', `${applications} application(s) are waiting for review.`, 'Show the applications waiting for review and their missing documents.', '/registrar/admissions'));
  }
  if (leaves) {
    items.push(item('leave-queue', 'warning', 'Leave approvals waiting', `${leaves} leave request(s) are waiting for a decision.`, 'Show the leave requests waiting for approval.', staffAbsencePath(ctx.role)));
  }
  if (year) {
    items.push(item(
      'promotion',
      'info',
      'Year-end promotion',
      `Review promotion readiness for ${year.name} before ending the year.`,
      'Are we ready to promote students this year?',
      '/academics/structure'
    ));
  }
  return items;
}

async function buildInsights(ctx) {
  cleanCache();
  const key = cacheKey(ctx);
  const cached = cache.get(key);
  if (cached && Date.now() - cached.createdAt < CACHE_TTL_MS) return cached.payload;

  let items = [];
  if (ctx.role === 'student') {
    items = (await Promise.all([attendanceInsight(ctx, ctx.student.studentId), selfAssignmentsInsight(ctx), reportCardInsight(ctx)])).filter(Boolean);
  } else if (TEACHER_ROLES.has(ctx.role)) {
    items = await teacherInsights(ctx);
  } else if (ctx.role === 'registrar') {
    items = await registrarInsights(ctx);
  } else if (ctx.role === 'academics') {
    items = await academicInsights(ctx);
  } else if (DIRECTOR_ROLES.has(ctx.role)) {
    items = await directorInsights(ctx);
  }

  const events = await eventsInsight(ctx);
  if (events) items.push(events);

  const payload = {
    role: ctx.role,
    roleLabel: ctx.roleLabel,
    generatedAt: new Date().toISOString(),
    items: items.slice(0, 5)
  };
  cache.set(key, { createdAt: Date.now(), payload });
  return payload;
}

function clearInsightsCache() {
  cache.clear();
}

module.exports = { buildInsights, clearInsightsCache };
