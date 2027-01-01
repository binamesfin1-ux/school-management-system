// ---------------------------------------------------------------------------
// BnexusAI authorized tool layer.
//
// Every tool is a controlled backend operation with its own authorization and
// data-scope checks derived from the session context (see bnexusContext.js).
// The LLM never touches the database and never runs queries. It asks for a tool;
// this layer decides whether the user may run it and returns a *summarized*
// result the LLM may then narrate. Numbers always come from here, so the LLM
// cannot fabricate school data.
// ---------------------------------------------------------------------------

const {
  Student, Subject, Mark, Attendance, PracticeQuiz, PassRule,
  TeacherAssignment, Registration, TransferRequest, ReportCard
} = require('../models');
const { defaultPassMark, passMarkMap } = require('./reportCard');
const { dataQualityReport, dataQualityText, dataQualityBlocks } = require('./bnexusDataQuality');
const { buildSchoolAnalytics } = require('./schoolAnalytics');
const { ctxCan, PERMISSIONS } = require('./bnexusContext');
const { explainFeature } = require('./bnexusKnowledge');
const { tools: academicTools } = require('./bnexusAcademicTools');
const { actions: actionTools } = require('./bnexusActions');
const { listNotifications, markNotificationsRead } = require('./bnexusNotificationTools');
const { buildSchoolHealthReport, allowedRoles: healthRoles } = require('./bnexusDiagnostics');
const { previewExport, createExport, MAX_ROWS: EXPORT_MAX_ROWS } = require('./bnexusExports');
const { CAPABILITIES } = require('./bnexusCapabilities');

const MAX_ROWS = 20;
const ATT_WINDOW = 90;
const sinceDate = () => new Date(Date.now() - ATT_WINDOW * 86400000).toISOString().slice(0, 10);

function round2(n) { return Math.round(n * 100) / 100; }

// ---- small shared helpers ---------------------------------------------------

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

async function passMarkFor(schoolId, grades) {
  const rules = await PassRule.find({ schoolId }).lean();
  const map = passMarkMap(schoolId, grades);
  // passMarkMap already applies defaultPassMark for missing rules.
  void rules;
  return map;
}

// Per-student evaluated average: mean of the two semesters per subject when both
// exist, else whichever single semester exists. Mirrors the analytics engine.
function subjectAverages(marks) {
  const per = new Map();
  marks.forEach(m => {
    if (m.score == null) return;
    const sid = String(m.subjectId && m.subjectId._id ? m.subjectId._id : m.subjectId);
    const name = (m.subjectId && m.subjectId.name) || 'Unknown';
    const key = sid;
    const cur = per.get(key) || { name, sem1: null, sem2: null, marks: 0 };
    if (m.semester === 1) cur.sem1 = m.score;
    if (m.semester === 2) cur.sem2 = m.score;
    cur.marks++;
    per.set(key, cur);
  });
  const rows = [];
  per.forEach((v) => {
    const evaluated = v.sem1 != null && v.sem2 != null ? (v.sem1 + v.sem2) / 2 : (v.sem1 != null ? v.sem1 : v.sem2);
    if (evaluated != null) rows.push({ subject: v.name, sem1: v.sem1, sem2: v.sem2, average: round2(evaluated), marks: v.marks });
  });
  return rows.sort((a, b) => b.average - a.average);
}

function overallAverage(rows) {
  if (!rows.length) return null;
  return round2(rows.reduce((a, r) => a + r.average, 0) / rows.length);
}

async function attendanceStats(schoolId, studentId) {
  const recs = await Attendance.find({ schoolId, studentId, date: { $gte: sinceDate() } }).select('date status').lean();
  const totals = {};
  recs.forEach(r => { totals[r.status] = (totals[r.status] || 0) + 1; });
  const total = recs.length;
  const absent = totals.absent || 0;
  return {
    total,
    absent,
    late: totals.late || 0,
    excused: totals.excused || 0,
    grantedLeave: totals.granted_leave || 0,
    approvedAbsence: totals.approved_absence || 0,
    rate: total ? round2(((total - absent) / total) * 100) : null
  };
}

function studentCore(s) {
  return {
    studentId: s.studentId,
    name: `${s.firstName} ${s.lastName}`,
    grade: s.grade,
    section: s.section,
    stream: s.stream || null,
    sex: s.sex || '',
    status: s.status || 'active',
    academicYear: s.academicYear || '',
    admissionDate: s.admissionDate || null
  };
}

// A listing's table is the answer; keep the summary factual too so even the
// offline fallback (which only uses the summary) names the students instead of
// just reporting a count.
function summarizeStudents(students) {
  const shown = students.slice(0, 12).map(s => `${s.firstName} ${s.lastName} (${s.studentId}, ${s.grade}-${s.section})`);
  const more = students.length > shown.length ? `; and ${students.length - shown.length} more` : '';
  return shown.join('; ') + more;
}

async function studentsScoped(schoolId, grade, section) {
  const q = { schoolId };
  if (grade != null) q.grade = grade;
  if (section) q.section = section;
  return Student.find(q).select('firstName lastName studentId grade section stream sex status academicYear admissionDate isSuspended').lean();
}

// ---- student self-service tools (always bound to the session's student) ----

async function selfProfile(ctx) {
  const s = ctx.student;
  const att = await attendanceStats(ctx.schoolId, s.studentId);
  return makeResult({
    tool: 'self_profile', affected: 1,
    summary: `${s.firstName} ${s.lastName} is in grade ${s.grade}-${s.section}${s.stream ? ' (' + s.stream + ')' : ''}, academic year ${s.academicYear || 'current'}, status ${s.status || 'active'}. 90-day attendance ${att.rate == null ? 'n/a' : att.rate + '%'}.`,
    blocks: [{
      type: 'stats', items: [
        { label: 'Name', value: `${s.firstName} ${s.lastName}` },
        { label: 'Class', value: `Grade ${s.grade}-${s.section}` },
        { label: 'Academic year', value: s.academicYear || 'Current' },
        { label: 'Status', value: s.status || 'Active' },
        { label: 'Attendance (90d)', value: att.rate == null ? '—' : `${att.rate}%` }
      ]
    }]
  });
}

async function selfMarks(ctx) {
  const s = ctx.student;
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: s.studentId }).populate('subjectId', 'name isEes').lean();
  const rows = subjectAverages(marks);
  const avg = overallAverage(rows);
  const rules = await passMarkFor(ctx.schoolId, [s.grade]);
  const pass = rules.get(s.grade) ?? defaultPassMark(s.grade);
  const best = rows[0];
  const weak = rows[rows.length - 1];
  const standing = avg == null ? 'No official marks yet' : (avg >= pass ? 'Passing' : 'Below pass mark');
  return makeResult({
    tool: 'self_marks', affected: rows.length,
    summary: rows.length
      ? `Overall average ${avg}% (pass mark ${pass}). Best subject: ${best.subject} (${best.average}%). Needs attention: ${weak.subject} (${weak.average}%). Standing: ${standing}.`
      : 'No official marks recorded yet.',
    blocks: [
      {
        type: 'stats', items: [
          { label: 'Overall average', value: avg == null ? '—' : `${avg}%` },
          { label: 'Pass mark', value: pass },
          { label: 'Standing', value: standing },
          { label: 'Best subject', value: best ? best.subject : '—' },
          { label: 'Needs attention', value: weak ? weak.subject : '—' }
        ]
      },
      {
        type: 'table', title: 'Subject averages', columns: ['Subject', 'Sem 1', 'Sem 2', 'Average'],
        rows: rows.map(r => [r.subject, r.sem1 == null ? '—' : r.sem1, r.sem2 == null ? '—' : r.sem2, `${r.average}%`])
      }
    ]
  });
}

async function selfPerformance(ctx) {
  const s = ctx.student;
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: s.studentId }).populate('subjectId', 'name isEes').lean();
  const rows = subjectAverages(marks);
  const sem1 = marks.filter(m => m.semester === 1 && m.score != null);
  const sem2 = marks.filter(m => m.semester === 2 && m.score != null);
  const a1 = sem1.length ? round2(sem1.reduce((a, m) => a + m.score, 0) / sem1.length) : null;
  const a2 = sem2.length ? round2(sem2.reduce((a, m) => a + m.score, 0) / sem2.length) : null;
  const change = a1 != null && a2 != null ? round2(a2 - a1) : null;
  const att = await attendanceStats(ctx.schoolId, s.studentId);
  const quizzes = await PracticeQuiz.find({ schoolId: ctx.schoolId, studentId: s.studentId, status: 'completed', percentage: { $ne: null } })
    .sort({ createdAt: -1 }).select('subject topic percentage createdAt').limit(5).lean();

  return makeResult({
    tool: 'self_performance', affected: rows.length,
    summary: [
      a1 != null && a2 != null ? `Semester 1 average ${a1}%, semester 2 average ${a2}% (change ${change >= 0 ? '+' : ''}${change}%).` : sem2.length || sem1.length ? `Current average reflects ${sem2.length ? 'semester 2' : 'semester 1'} marks.` : 'No semester marks to compare yet.',
      `${rows.length} subjects: best ${rows[0] ? rows[0].subject + ' ' + rows[0].average + '%' : '—'}, weakest ${rows.length > 1 ? rows[rows.length - 1].subject + ' ' + rows[rows.length - 1].average + '%' : '—'}.`,
      att.rate == null ? 'Attendance: not enough records.' : `Attendance ${att.rate}% over the last ${ATT_WINDOW} days.`
    ].join('\n'),
    blocks: [
      {
        type: 'insight', title: 'Performance trend', tone: change == null ? 'info' : change >= 0 ? 'success' : 'warning',
        lines: [a1 == null || a2 == null ? `Comparing semester averages: ${a1 == null ? 'semester 1' : 'semester 2'} has no recorded marks yet.` : `Semester 1 ${a1}% → Semester 2 ${a2}% (${change >= 0 ? '+' : ''}${change}%).`]
      },
      {
        type: 'stats', items: [
          { label: 'Subjects', value: rows.length },
          { label: 'Best', value: rows[0] ? rows[0].subject : '—' },
          { label: 'Weakest', value: rows.length > 1 ? rows[rows.length - 1].subject : '—' },
          { label: 'Attendance (90d)', value: att.rate == null ? '—' : `${att.rate}%` },
          { label: 'Absences (90d)', value: att.absent }
        ]
      },
      ...(quizzes.length ? [{
        type: 'table', title: 'Recent practice quizzes', columns: ['Subject', 'Topic', 'Score'],
        rows: quizzes.map(q => [q.subject, q.topic, `${q.percentage}%`])
      }] : [])
    ]
  });
}

async function selfAttendance(ctx) {
  const s = ctx.student;
  const att = await attendanceStats(ctx.schoolId, s.studentId);
  const recent = await Attendance.find({ schoolId: ctx.schoolId, studentId: s.studentId, date: { $gte: sinceDate() }, status: { $in: ['absent', 'late'] } })
    .sort({ date: -1 }).limit(10).select('date status reason').lean();
  return makeResult({
    tool: 'self_attendance', affected: att.total,
    summary: att.rate == null
      ? 'Not enough attendance records to compute a rate.'
      : `Attendance ${att.rate}% over the last ${ATT_WINDOW} days: ${att.absent} absent, ${att.late} late, ${att.excused} excused, ${att.grantedLeave} granted leave.`,
    blocks: [
      {
        type: 'stats', items: [
          { label: 'Attendance rate', value: att.rate == null ? '—' : `${att.rate}%` },
          { label: 'Days recorded', value: att.total },
          { label: 'Absent', value: att.absent },
          { label: 'Late', value: att.late },
          { label: 'Excused / leave', value: att.excused + att.grantedLeave + att.approvedAbsence }
        ]
      },
      ...(recent.length ? [{
        type: 'table', title: 'Recent absences / lateness', columns: ['Date', 'Status', 'Reason'],
        rows: recent.map(r => [r.date, r.status, r.reason || '—'])
      }] : [])
    ]
  });
}

async function selfSubjects(ctx) {
  const s = ctx.student;
  const q = { schoolId: ctx.schoolId, gradeLevel: s.grade };
  const subjects = await Subject.find(q).select('name isEes').lean();
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: s.studentId }).distinct('subjectId');
  const marked = new Set(String(marks).split(',').filter(Boolean));
  return makeResult({
    tool: 'self_subjects', affected: subjects.length,
    summary: `You take ${subjects.length} subject(s) in grade ${s.grade}${s.stream ? ' (' + s.stream + ')' : ''}.`,
    blocks: [{
      type: 'table', title: `Subjects — Grade ${s.grade}`, columns: ['Subject', 'Type', 'Marks recorded'],
      rows: subjects.map(sub => [sub.name, sub.isEes ? 'Decisive' : 'Non-decisive', marked.has(String(sub._id)) ? 'Yes' : 'No'])
    }]
  });
}

async function selfHistory(ctx) {
  const s = ctx.student;
  const history = (s.academicHistory || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
  const statusHistory = (s.statusHistory || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
  const cards = await ReportCard.countDocuments({ schoolId: ctx.schoolId, studentId: s.studentId });
  return makeResult({
    tool: 'self_history', affected: history.length + statusHistory.length,
    summary: [
      `Academic history entries: ${history.length || 0}.`,
      cards ? `Published report cards on file: ${cards}.` : 'No published report card yet.',
      s.transferredTo ? `Transferred to ${s.transferredTo}.` : ''
    ].filter(Boolean).join(' '),
    blocks: [
      {
        type: 'table', title: 'Academic history', columns: ['Type', 'From', 'To', 'Date'],
        rows: history.slice(0, MAX_ROWS).map(h => [h.type, h.fromGrade ? `Grade ${h.fromGrade}-${h.fromSection || ''}` : '—', h.toGrade ? `Grade ${h.toGrade}` : '—', h.date ? firstDate(h.date) : '—'])
      },
      ...(statusHistory.length ? [{
        type: 'table', title: 'Status history', columns: ['Status', 'Date', 'Reason'],
        rows: statusHistory.slice(0, MAX_ROWS).map(h => [h.status, firstDate(h.date), h.reason || '—'])
      }] : [])
    ]
  });
}

function firstDate(d) { try { return new Date(d).toISOString().slice(0, 10); } catch { return '—'; } }

// ---- staff: teacher tools (scope = their own assignments) ------------------

async function teacherScope(ctx) {
  if (ctx.isHomeroomTeacher) {
    if (!ctx.homeroomGrade) return null;
    return { grades: [ctx.homeroomGrade], sections: [ctx.homeroomSection || 'A'], subjectIds: null };
  }
  if (ctx.isSubjectTeacher) {
    const asgn = await TeacherAssignment.find({ schoolId: ctx.schoolId, adminId: ctx.identity.id, assignmentType: 'subject' }).select('subjectId gradeLevel section').lean();
    if (!asgn.length) return null;
    const grades = [...new Set(asgn.map(a => a.gradeLevel).filter(Boolean))];
    const sections = [...new Set(asgn.map(a => a.section).filter(Boolean))];
    const subjectIds = [...new Set(asgn.map(a => String(a.subjectId)).filter(Boolean))];
    return { grades, sections, subjectIds };
  }
  return null;
}

async function myClass(ctx) {
  const scope = await teacherScope(ctx);
  if (!scope) return denied(ctx.roleLabel, 'my_class', 'You have no assigned class to view. Ask your school admin to assign you a homeroom or subject class.');
  let students = [];
  for (const g of scope.grades) {
    const secs = scope.sections.length ? scope.sections : ['A'];
    for (const sec of secs) students = students.concat(await studentsScoped(ctx.schoolId, g, sec));
  }
  const unique = [...new Map(students.map(s => [s.studentId, s])).values()];
  const attMap = new Map();
  for (const s of unique) attMap.set(s.studentId, await attendanceStats(ctx.schoolId, s.studentId));
  const below80 = unique.filter(s => (attMap.get(s.studentId).rate ?? 100) < 80).length;

  return makeResult({
    tool: 'my_class', affected: unique.length,
    summary: `Your class has ${unique.length} students (scope: ${scope.grades.map(g => g).join(',')} grade(s)). ${below80} student(s) below 80% attendance in the last ${ATT_WINDOW} days.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Students', value: unique.length }, { label: 'Below 80% attendance', value: below80 }] },
      {
        type: 'table', title: 'Class roster', columns: ['ID', 'Name', 'Class', 'Attendance'],
        rows: unique.slice(0, MAX_ROWS).map(s => [s.studentId, `${s.firstName} ${s.lastName}`, `${s.grade}-${s.section}`, attMap.get(s.studentId).rate == null ? '—' : `${attMap.get(s.studentId).rate}%`])
      }
    ]
  });
}

async function mySubjectMarks(ctx) {
  const scope = await teacherScope(ctx);
  if (!scope) return denied(ctx.roleLabel, 'my_subject_marks', 'You have no assigned subject/class on record.');
  const students = [];
  for (const g of scope.grades) {
    const secs = scope.sections.length ? scope.sections : ['A'];
    for (const sec of secs) students.push(...await studentsScoped(ctx.schoolId, g, sec));
  }
  const ids = [...new Map(students.map(s => [s.studentId, s])).values()];

  const subjectFilter = scope.subjectIds ? { subjectId: { $in: scope.subjectIds } } : {};
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: { $in: ids.map(s => s.studentId) }, ...subjectFilter })
    .populate('subjectId', 'name').lean();

  const byStudent = new Map();
  marks.forEach(m => {
    if (m.score == null) return;
    const name = (m.subjectId && m.subjectId.name) || 'subject';
    const cur = byStudent.get(m.studentId) || { name: `${m.studentId}`, subject: name, sum: 0, n: 0 };
    cur.sum += m.score; cur.n++;
    byStudent.set(m.studentId, cur);
  });
  const currentYearMarkCount = await Mark.countDocuments({ schoolId: ctx.schoolId, studentId: { $in: ids.map(s => s.studentId) }, ...subjectFilter });
  const rows = ids.map(s => {
    const av = byStudent.get(s.studentId);
    return { studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, class: `${s.grade}-${s.section}`, avg: av ? round2(av.sum / av.n) : null };
  });

  const rules = await passMarkFor(ctx.schoolId, ids.map(s => s.grade));
  let atRisk = rows.filter(r => r.avg != null && r.avg < (rules.get(ids.find(s => s.studentId === r.studentId)?.grade) ?? defaultPassMark(ids.find(s => s.studentId === r.studentId)?.grade ?? 0)));
  const noMarks = rows.filter(r => r.avg == null).length;

  return makeResult({
    tool: 'my_subject_marks', affected: rows.length,
    summary: `${rows.length} student(s) in your assigned classes. ${noMarks} have no recorded marks for your subject(s). ${atRisk.length} below the pass mark.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Students', value: rows.length }, { label: 'No marks recorded', value: noMarks }, { label: 'Below pass mark', value: atRisk.length }] },
      {
        type: 'table', title: 'Subject performance', columns: ['ID', 'Name', 'Class', 'Average'],
        rows: rows.slice(0, MAX_ROWS).map(r => [r.studentId, r.name, r.class, r.avg == null ? '—' : `${r.avg}%`])
      },
      ...(currentYearMarkCount ? [{ type: 'insight', title: 'Mark records', tone: 'info', lines: [`${currentYearMarkCount} recorded mark(s) across the assigned subject scope.`] }] : [])
    ]
  });
}

async function atRisk(ctx) {
  const scope = await teacherScope(ctx);
  if (!scope) return denied(ctx.roleLabel, 'at_risk', 'You have no assigned class to analyse for at-risk students.');
  const students = [];
  for (const g of scope.grades) for (const sec of (scope.sections.length ? scope.sections : ['A'])) students.push(...await studentsScoped(ctx.schoolId, g, sec));
  const ids = [...new Map(students.map(s => [s.studentId, s])).values()];
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: { $in: ids.map(s => s.studentId) } }).select('studentId score semester subjectId').lean();
  const avMap = new Map();
  marks.forEach(m => { if (m.score != null) { const c = avMap.get(m.studentId) || { sum: 0, n: 0 }; c.sum += m.score; c.n++; avMap.set(m.studentId, c); } });
  const rules = await passMarkFor(ctx.schoolId, ids.map(s => s.grade));
  const alerts = [];
  for (const s of ids) {
    const av = avMap.get(s.studentId);
    const avg = av ? av.sum / av.n : null;
    const pass = rules.get(s.grade) ?? defaultPassMark(s.grade);
    const att = await attendanceStats(ctx.schoolId, s.studentId);
    const attLow = (att.rate ?? 100) < 80;
    if ((avg != null && avg < pass) || attLow) {
      alerts.push({ studentId: s.studentId, name: `${s.firstName} ${s.lastName}`, class: `${s.grade}-${s.section}`, average: avg == null ? '—' : `${round2(avg)}%`, attendance: att.rate == null ? '—' : `${att.rate}%`, reason: (avg != null && avg < pass ? 'below pass mark' : '') + (attLow ? (avg != null && avg < pass ? ' and ' : '') + 'attendance below 80%' : '') });
    }
  }
  return makeResult({
    tool: 'at_risk', affected: alerts.length,
    summary: alerts.length ? `${alerts.length} student(s) in your scope need attention.` : 'No at-risk students detected in your assigned classes right now.',
    blocks: alerts.length ? [{
      type: 'table', title: 'Students needing attention', columns: ['ID', 'Name', 'Class', 'Average', 'Attendance', 'Signal'],
      rows: alerts.slice(0, MAX_ROWS).map(a => [a.studentId, a.name, a.class, a.average, a.attendance, a.reason])
    }] : [{ type: 'insight', title: 'All clear', tone: 'success', lines: ['No students in your assigned classes are currently flagged.'] }]
  });
}

// ---- registrar / academics / director: records & administration ------------

async function searchStudents(ctx, args = {}) {
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_VIEW)) return denied(ctx.roleLabel, 'search_students');
  const q = { schoolId: ctx.schoolId };
  if (args.grade != null) q.grade = Number(args.grade);
  if (args.section) q.section = args.section;
  if (args.status) q.status = args.status;
  if (args.q) {
    const term = args.q.trim().toLowerCase();
    const nameRe = new RegExp(term.split(/\s+/).map(escapeRe).join('.*'), 'i');
    const students = await Student.find({ schoolId: ctx.schoolId, $or: [
      { firstName: { $regex: nameRe } }, { lastName: { $regex: nameRe } },
      { studentId: { $regex: new RegExp(escapeRe(term), 'i') } }
    ], ...(q.grade != null ? { grade: q.grade } : {}), ...(q.section ? { section: q.section } : {}), ...(q.status ? { status: q.status } : {}) })
      .select('firstName lastName studentId grade section stream status academicYear admissionDate isSuspended').sort({ grade: 1, lastName: 1 }).limit(MAX_ROWS + 1).lean();
    return makeResult({
      tool: 'search_students', affected: students.length,
      summary: `Found ${students.length} student(s): ${summarizeStudents(students)}.`,
      blocks: [{
        type: 'table', title: 'Student search results', columns: ['ID', 'Name', 'Class', 'Stream', 'Status', 'Academic year'],
        rows: students.slice(0, MAX_ROWS).map(s => [s.studentId, `${s.firstName} ${s.lastName}`, `${s.grade}-${s.section}`, s.stream || '—', s.status || 'active', s.academicYear || '—'])
      }, ...(students.length > MAX_ROWS ? [{ type: 'insight', title: 'Truncated', tone: 'info', lines: ['Showing the first 20 matches — narrow the search with a name, grade or section.'] }] : [])]
    });
  }

  // Filtered listing (grade/section/status).
  const students = await Student.find(q).select('firstName lastName studentId grade section stream status academicYear admissionDate isSuspended').sort({ grade: 1, section: 1, lastName: 1 }).limit(MAX_ROWS + 1).lean();
  const label = [args.grade ? `Grade ${args.grade}` : '', args.section ? `Section ${args.section}` : '', args.status ? args.status : ''].filter(Boolean).join(' · ') || 'all active grades';
  return makeResult({
    tool: 'search_students', affected: students.length,
    summary: `${students.length} student(s) in scope (${label}): ${summarizeStudents(students)}.`,
    blocks: [{
      type: 'table', title: `Students — ${label}`, columns: ['ID', 'Name', 'Class', 'Status'],
      rows: students.slice(0, MAX_ROWS).map(s => [s.studentId, `${s.firstName} ${s.lastName}`, `${s.grade}-${s.section}`, s.status || 'active'])
    }]
  });
}

function escapeRe(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

async function getStudent(ctx, args = {}) {
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_VIEW)) return denied(ctx.roleLabel, 'get_student');
  let s;
  if (args.studentId) s = await Student.findOne({ schoolId: ctx.schoolId, studentId: args.studentId }).lean();
  if (!s && args.q) {
    const term = args.q.trim().toLowerCase();
    s = await Student.findOne({ schoolId: ctx.schoolId, $or: [
      { firstName: { $regex: new RegExp(escapeRe(term.split(/\s+/)[0] || ''), 'i') } },
      { lastName: { $regex: new RegExp(escapeRe(term.split(/\s+/)[0] || ''), 'i') } },
      { studentId: term }
    ] }).lean();
  }
  if (!s) {
    return { ok: false, reason: 'not_found', tool: 'get_student', blocks: [{ type: 'insight', title: 'Not found', tone: 'info', lines: ['No student matched that name or ID. Check the spelling or student ID and try again.'] }], summary: 'Student not found.' };
  }
  const marks = await Mark.find({ schoolId: ctx.schoolId, studentId: s.studentId }).populate('subjectId', 'name').lean();
  const avg = overallAverage(subjectAverages(marks));
  const att = await attendanceStats(ctx.schoolId, s.studentId);
  const core = studentCore(s);
  return makeResult({
    tool: 'get_student', affected: 1,
    summary: `${core.name} (ID ${core.studentId}), grade ${core.grade}-${core.section}, status ${core.status}. Average ${avg == null ? 'n/a' : avg + '%'}, attendance ${att.rate == null ? 'n/a' : att.rate + '%'}.`,
    blocks: [{
      type: 'stats', items: [
        { label: 'Name', value: core.name },
        { label: 'ID', value: core.studentId },
        { label: 'Class', value: `Grade ${core.grade}-${core.section}` },
        { label: 'Status', value: core.status },
        { label: 'Average', value: avg == null ? '—' : `${avg}%` },
        { label: 'Attendance (90d)', value: att.rate == null ? '—' : `${att.rate}%` }
      ]
    }]
  });
}

async function getStudentHistory(ctx, args = {}) {
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_HISTORY)) return denied(ctx.roleLabel, 'get_student_history');
  const s = args.studentId
    ? await Student.findOne({ schoolId: ctx.schoolId, studentId: args.studentId }).lean()
    : args.q
      ? await Student.findOne({ schoolId: ctx.schoolId, $or: [{ studentId: args.q }, { firstName: new RegExp(escapeRe(args.q.split(/\s+/)[0] || ''), 'i') }, { lastName: new RegExp(escapeRe(args.q.split(/\s+/)[0] || ''), 'i') }] }).lean()
      : null;
  if (!s) return { ok: false, reason: 'not_found', tool: 'get_student_history', blocks: [], summary: 'Student not found.' };
  const history = (s.academicHistory || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
  const statusHistory = (s.statusHistory || []).slice().sort((a, b) => new Date(b.date) - new Date(a.date));
  return makeResult({
    tool: 'get_student_history', affected: history.length + statusHistory.length,
    summary: `${s.firstName} ${s.lastName} (${s.studentId}): ${history.length} academic history entr${history.length === 1 ? 'y' : 'ies'}, ${statusHistory.length} status change(s).`,
    blocks: [
      { type: 'table', title: 'Academic history', columns: ['Type', 'From', 'To', 'Date'], rows: history.slice(0, MAX_ROWS).map(h => [h.type, h.fromGrade ? `G${h.fromGrade}-${h.fromSection || ''}` : '—', h.toGrade ? `G${h.toGrade}` : '—', firstDate(h.date)]) },
      { type: 'table', title: 'Status history', columns: ['Status', 'Date', 'Reason'], rows: statusHistory.slice(0, MAX_ROWS).map(h => [h.status, firstDate(h.date), h.reason || '—']) }
    ]
  });
}

async function admissionsTool(ctx) {
  if (!ctx.isRegistrar) return denied(ctx.roleLabel, 'admissions', 'Admissions belongs to the registrar workspace.');
  const [regs, statusRows] = await Promise.all([
    Registration.find({ schoolId: ctx.schoolId }).sort({ createdAt: -1 }).limit(MAX_ROWS + 1).select('studentInfo status grade section createdAt').lean(),
    Registration.aggregate([
      { $match: { schoolId: ctx.schoolId } },
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ])
  ]);
  const counts = { pending: 0, under_review: 0, additional_info_required: 0, approved: 0, rejected: 0, incomplete: 0, total: 0 };
  statusRows.forEach(r => {
    counts[r._id] = r.count;
    counts.total += r.count;
  });
  return makeResult({
    tool: 'admissions', affected: counts.total,
    summary: `Admission requests on file: ${counts.total}. ${counts.pending} pending, ${counts.under_review} under review, ${counts.additional_info_required} need more information, ${counts.incomplete} draft(s), ${counts.approved} approved.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Total', value: counts.total }, { label: 'Pending review', value: counts.pending + counts.under_review + counts.additional_info_required }, { label: 'Incomplete', value: counts.incomplete }, { label: 'Approved', value: counts.approved }] },
      {
        type: 'table', title: 'Admission requests', columns: ['Applicant', 'Grade', 'Status', 'Submitted'],
        rows: regs.slice(0, MAX_ROWS).map(r => [r.studentInfo?.fullName || '—', r.grade ?? '—', r.status, firstDate(r.createdAt)])
      }
    ]
  });
}

async function transfersTool(ctx) {
  if (!ctx.isRegistrar) return denied(ctx.roleLabel, 'transfers', 'Transfer records belong to the registrar workspace.');
  const transfers = await TransferRequest.find({ $or: [{ sourceSchoolId: ctx.schoolId }, { destinationSchoolId: ctx.schoolId }] })
    .sort({ createdAt: -1 }).limit(MAX_ROWS + 1).select('studentName studentId grade status reason requestedByName createdAt').lean();
  const counts = { pending: 0, released: 0, approved: 0, rejected: 0, declined: 0 };
  transfers.forEach(t => { counts[t.status] = (counts[t.status] || 0) + 1; });
  return makeResult({
    tool: 'transfers', affected: transfers.length,
    summary: `${transfers.length} transfer record(s) involving this school. ${counts.pending} pending release, ${counts.released} awaiting acceptance.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Transfer records', value: transfers.length }, { label: 'Pending release', value: counts.pending }, { label: 'Awaiting receiver', value: counts.released }, { label: 'Approved', value: counts.approved }] },
      {
        type: 'table', title: 'Transfers', columns: ['Student', 'Grade', 'Status', 'Requested by'],
        rows: transfers.slice(0, MAX_ROWS).map(t => [t.studentName || t.studentId || '—', t.grade ?? '—', t.status, t.requestedByName || '—'])
      }
    ]
  });
}

async function dataQuality(ctx) {
  if (!ctxCan(ctx, PERMISSIONS.STUDENTS_VIEW)) return denied(ctx.roleLabel, 'data_quality');
  const report = await dataQualityReport(ctx.schoolId);
  return makeResult({
    tool: 'data_quality', affected: report.totalIssues,
    summary: dataQualityText(report),
    blocks: dataQualityBlocks(report)
  });
}

async function schoolPerformance(ctx) {
  if (!ctx.isAcademic && !ctx.isDirector) return denied(ctx.roleLabel, 'school_performance');
  const analytics = await buildSchoolAnalytics(ctx.schoolId);
  const t = analytics.totals;
  const p = analytics.performance;
  const top = (analytics.topPerformers || []).slice(0, 5);
  const weak = (analytics.subjects || []).filter(s => s.passRate != null && s.passRate < 50).slice(0, 5);
  // Breakdown fields (e.g. failed: { count, male, female }) must never reach a
  // summary string or a table/stat cell: React would crash on [object Object].
  const failedCount = p.failed && typeof p.failed === 'object'
    ? (p.failed.count ?? p.failed.total ?? null)
    : (p.failed ?? 0);
  return makeResult({
    tool: 'school_performance', affected: t.students || 0,
    summary: `School performance: ${t.students} students, ${t.subjects} subjects, ${p.passRate == null ? 'no marks yet' : round2(p.passRate) + '% pass rate'}. Failed: ${failedCount ?? '—'}. Top: ${top.map(x => x.name).join(', ') || 'n/a'}.`,
    blocks: [
      { type: 'stats', items: [
        { label: 'Students', value: t.students }, { label: 'Subject average', value: p.schoolAverage == null ? '—' : `${round2(p.schoolAverage)}%` },
        { label: 'Pass rate', value: p.passRate == null ? '—' : `${round2(p.passRate)}%` }, { label: 'Failed', value: failedCount ?? 0 },
        { label: 'Teachers', value: t.teachers }, { label: 'Exams run', value: t.examsRun }
      ] },
      ...(top.length ? [{ type: 'table', title: 'Top performers', columns: ['Name', 'Grade', 'Average'], rows: top.map(x => [x.name, `${x.grade}-${x.section || ''}`, `${round2(x.avg)}%`]) }] : []),
      ...(weak.length ? [{ type: 'insight', title: 'Subjects under half pass', tone: 'warning', lines: weak.map(w => `${w.name} (Grade ${w.grade})`) }] : [])
    ]
  });
}

async function attendanceAnalysis(ctx) {
  if (!ctx.isAcademic && !ctx.isDirector && !ctx.isRegistrar) return denied(ctx.roleLabel, 'attendance_analysis');
  const analytics = await buildSchoolAnalytics(ctx.schoolId);
  const att = analytics.attendance || {};
  const byGrade = att.grades || [];
  return makeResult({
    tool: 'attendance_analysis', affected: att.recordCount || 0,
    summary: `School attendance: ${att.schoolRate == null ? 'not enough records' : att.schoolRate + '%'} over ${att.windowDays || 'the last period'} days (${att.studentsTracked || 0} students tracked).`,
    blocks: [
      { type: 'stats', items: [{ label: 'School rate', value: att.schoolRate == null ? '—' : `${round2(att.schoolRate)}%` }, { label: 'Students tracked', value: att.studentsTracked || 0 }, { label: 'Records', value: att.recordCount || 0 }] },
      ...(byGrade.length ? [{ type: 'table', title: 'Attendance by grade', columns: ['Grade', 'Rate'], rows: byGrade.slice(0, MAX_ROWS).map(g => [g.grade, g.rate == null ? '—' : `${round2(g.rate)}%`]) }] : [])
    ]
  });
}

async function enrollmentAnalysis(ctx) {
  if (!ctx.isAcademic && !ctx.isDirector && !ctx.isRegistrar) return denied(ctx.roleLabel, 'enrollment_analysis');
  const students = await Student.find({ schoolId: ctx.schoolId }).select('grade status admissionDate academicYear').lean();
  const byGrade = {};
  const byStatus = {};
  students.forEach(s => {
    byGrade[s.grade] = (byGrade[s.grade] || 0) + 1;
    byStatus[s.status || 'active'] = (byStatus[s.status || 'active'] || 0) + 1;
  });
  const currentYear = new Date().getFullYear();
  const admittedThisYear = students.filter(s => s.admissionDate && new Date(s.admissionDate).getFullYear() === currentYear).length;
  const active = byStatus.active || 0;
  return makeResult({
    tool: 'enrollment_analysis', affected: students.length,
    summary: `${students.length} students on record (${active} active). ${admittedThisYear} admitted in ${currentYear}. Grades covered: ${Object.keys(byGrade).sort((a, b) => a - b).join(', ') || 'none'}.`,
    blocks: [
      { type: 'stats', items: [{ label: 'Total students', value: students.length }, { label: 'Active', value: active }, { label: `Admitted ${currentYear}`, value: admittedThisYear }] },
      { type: 'table', title: 'Enrollment by grade', columns: ['Grade', 'Students'], rows: Object.entries(byGrade).sort((a, b) => a[0] - b[0]).map(([g, n]) => [g, n]) }
    ]
  });
}

async function schoolOverview(ctx) {
  if (!ctx.isDirector) return denied(ctx.roleLabel, 'school_overview', 'The school overview is available to the director.');
  const school = await require('../models').School.findById(ctx.schoolId).select('name').lean();
  const analytics = await buildSchoolAnalytics(ctx.schoolId);
  const t = analytics.totals;
  const p = analytics.performance;
  const students = await Student.countDocuments({ schoolId: ctx.schoolId });
  return makeResult({
    tool: 'school_overview', affected: students,
    summary: `School overview for ${school?.name || 'this school'}: ${students} students, ${t.teachers} teachers, ${t.subjects} subjects, ${p.passRate == null ? 'no results yet' : 'pass rate ' + round2(p.passRate) + '%'}, school average ${p.schoolAverage == null ? 'n/a' : round2(p.schoolAverage) + '%'}.`,
    blocks: [{
      type: 'stats', items: [
        { label: 'School', value: school?.name || '—' }, { label: 'Students', value: students },
        { label: 'Teachers', value: t.teachers }, { label: 'Subjects', value: t.subjects },
        { label: 'Pass rate', value: p.passRate == null ? '—' : `${round2(p.passRate)}%` }, { label: 'School average', value: p.schoolAverage == null ? '—' : `${round2(p.schoolAverage)}%` }
      ]
    }]
  });
}

// ---- Diagnostics and reports -------------------------------------------------

async function schoolHealthCheck(ctx) {
  if (!healthRoles(ctx.role)) {
    return denied(ctx.roleLabel, 'school_health_check', 'School diagnostics are available to academic leadership, the registrar and directors. Teaching and student accounts get their own scoped reports instead.');
  }
  const report = await buildSchoolHealthReport({ schoolId: ctx.schoolId, role: ctx.role });
  if (!report) {
    return denied(ctx.roleLabel, 'school_health_check', 'School diagnostics are not available to your role.');
  }
  return {
    ok: true,
    tool: 'school_health_check',
    level: 1,
    affected: report.affected,
    requiresConfirmation: false,
    summary: report.summary,
    blocks: report.blocks,
    findings: report.findings,
    checks: report.checks,
    scope: report.scope,
    counts: report.counts
  };
}

// Report previews are composed from the same read tools the role can already
// run, so every section is real, already-authorized data. Nothing is published
// and no new permission is introduced by previewing a report.
const REPORT_SECTIONS = {
  student: [
    ['self_profile', 'Profile'],
    ['self_marks', 'Results'],
    ['self_attendance', 'Attendance'],
    ['self_timetable', 'Timetable'],
    ['self_assignments', 'Assignments']
  ],
  homeroom_teacher: [
    ['my_class', 'Class overview'],
    ['my_subject_marks', 'Subject performance'],
    ['at_risk', 'Students needing attention'],
    ['my_timetable', 'Teaching timetable']
  ],
  subject_teacher: [
    ['my_class', 'Class overview'],
    ['my_subject_marks', 'Subject performance'],
    ['at_risk', 'Students needing attention'],
    ['my_timetable', 'Teaching timetable']
  ],
  registrar: [
    ['pending_applications', 'Admissions queue'],
    ['admissions', 'Admissions summary'],
    ['data_quality', 'Data quality'],
    ['enrollment_analysis', 'Enrollment']
  ],
  academics: [
    ['school_performance', 'Performance'],
    ['attendance_analysis', 'Attendance'],
    ['exams_awaiting_marks', 'Exams awaiting marks'],
    ['data_quality', 'Data quality'],
    ['school_health_check', 'Readiness']
  ],
  admin: [
    ['school_overview', 'School overview'],
    ['school_performance', 'Performance'],
    ['attendance_analysis', 'Attendance'],
    ['data_quality', 'Data quality'],
    ['school_health_check', 'Readiness']
  ],
  director: [
    ['school_overview', 'School overview'],
    ['school_performance', 'Performance'],
    ['attendance_analysis', 'Attendance'],
    ['data_quality', 'Data quality'],
    ['school_health_check', 'Readiness']
  ]
};

async function reportPreview(ctx) {
  const defs = REPORT_SECTIONS[ctx.role] || [];
  if (!defs.length) {
    return denied(ctx.roleLabel, 'report_preview', 'A report preview is not available for your role.');
  }
  const sections = [];
  for (const [tool, title] of defs) {
    const fn = REPORT_TOOL_FNS[tool];
    if (typeof fn !== 'function') continue;
    const result = await fn(ctx);
    if (!result || !result.ok) continue;
    sections.push({
      tool,
      title,
      summary: result.summary || '',
      blocks: result.blocks || []
    });
  }
  if (!sections.length) {
    return {
      ok: false,
      reason: 'not_found',
      tool: 'report_preview',
      summary: 'No authorized data was available to build a report preview.',
      blocks: []
    };
  }
  return {
    ok: true,
    tool: 'report_preview',
    level: 1,
    affected: sections.length,
    requiresConfirmation: false,
    summary: `Report preview for ${ctx.roleLabel}: ${sections.length} live section(s) — ${sections.map((section) => section.title).join(', ')}.`,
    blocks: [{
      type: 'report',
      title: 'Report preview',
      role: ctx.roleLabel,
      generatedAt: new Date().toISOString(),
      sections
    }]
  };
}

const REPORT_TOOL_FNS = {
  self_profile: selfProfile,
  self_marks: selfMarks,
  self_attendance: selfAttendance,
  self_timetable: academicTools.self_timetable,
  self_assignments: academicTools.self_assignments,
  my_class: myClass,
  my_subject_marks: mySubjectMarks,
  at_risk: atRisk,
  my_timetable: academicTools.my_timetable,
  pending_applications: academicTools.pending_applications,
  admissions: admissionsTool,
  data_quality: dataQuality,
  enrollment_analysis: enrollmentAnalysis,
  school_performance: schoolPerformance,
  attendance_analysis: attendanceAnalysis,
  exams_awaiting_marks: academicTools.exams_awaiting_marks,
  school_overview: schoolOverview,
  school_health_check: schoolHealthCheck
};

// ---- Level 2: prepare (never commits). Confirmation is enforced before the
// downstream action is exposed, and every confirmation is audited. -------------

async function exportPreview(ctx, args = {}, options = {}) {
  if (!ctx.isDirector && ctx.role !== 'director') {
    return denied(ctx.roleLabel, 'export_preview', 'Data export is a director-only action.');
  }

  // Confirmed pass: generate the real CSV through the shared Export Center and
  // hold it behind a one-time, user- and school-bound token.
  if (options.confirmed) {
    const created = await createExport({
      schoolId: ctx.schoolId,
      userId: ctx.identity.id,
      args
    });
    if (!created.ok) {
      return {
        ok: false,
        reason: created.reason || 'invalid',
        tool: 'export_preview',
        summary: created.message || 'The export could not be generated.',
        blocks: [{
          type: 'insight',
          tone: 'warning',
          title: 'Export not generated',
          lines: [created.message || 'The export could not be generated.']
        }]
      };
    }
    return {
      ok: true,
      tool: 'export_preview',
      level: 2,
      affected: created.count,
      direct: true,
      reversible: false,
      summary: `Export ready: ${created.filename} with ${created.count} row(s). The download link expires in 10 minutes and works once.`,
      blocks: [{
        type: 'insight',
        tone: 'success',
        title: 'Export ready',
        lines: [
          `Dataset: ${created.datasetLabel}`,
          `Rows: ${created.count}`,
          `File: ${created.filename}`,
          'The download is logged in the AI audit trail and can only be used once.'
        ]
      }],
      export: {
        token: created.token,
        filename: created.filename,
        count: created.count,
        dataset: created.datasetLabel
      }
    };
  }

  // First pass: show the exact scope from the same dataset definition the Export
  // page uses. No file is generated and no download link is exposed yet.
  const preview = await previewExport({ schoolId: ctx.schoolId, args });
  const count = preview.count || 0;
  if (count > EXPORT_MAX_ROWS) {
    return {
      ok: false,
      reason: 'too_large',
      tool: 'export_preview',
      summary: `That export has ${count.toLocaleString()} rows, above the ${EXPORT_MAX_ROWS.toLocaleString()}-row limit. Narrow the scope and try again.`,
      blocks: [{
        type: 'insight',
        tone: 'warning',
        title: 'Export too large',
        lines: [`${count.toLocaleString()} rows requested; the limit is ${EXPORT_MAX_ROWS.toLocaleString()}.`, 'Add a grade or section filter and try again.']
      }]
    };
  }
  if (!count) {
    // Still a valid preview: the scope is real, it just currently has no rows.
    // Confirming would generate nothing, so the warning says so up front.
    return {
      ok: true,
      tool: 'export_preview',
      level: 2,
      affected: 0,
      requiresConfirmation: true,
      reversible: false,
      summary: `Export preview: ${preview.datasetLabel} — no records match this scope. Adjust the grade, section or dataset before confirming.`,
      blocks: [{
        type: 'insight',
        tone: 'warning',
        title: 'Nothing to export',
        lines: ['No records match that scope. Adjust the grade, section or dataset and try again.']
      }]
    };
  }

  return {
    ok: true,
    tool: 'export_preview',
    level: 2,
    affected: count,
    requiresConfirmation: true,
    reversible: false,
    summary: `Export preview: ${preview.datasetLabel} — ${count} record(s). Confirmation required before a CSV is generated.`,
    blocks: [
      {
        type: 'insight',
        title: 'Export preview',
        tone: 'info',
        lines: [
          `Dataset: ${preview.datasetLabel}`,
          `Records: ${count}`,
          'Format: CSV, using the same fields and school isolation as the Export page.',
          'No file exists until you confirm. The finished download is one-time and expires in 10 minutes.'
        ]
      },
      {
        type: 'table',
        title: 'Fields included',
        columns: ['Field'],
        rows: preview.fields.map((field) => [field.label])
      }
    ]
  };
}

// ---- role-scoped capability list (for quick actions UI + LLM context) --------

function availableTools(ctx) {
  // The capability registry is the single source of truth for what a role may
  // discover. The tool layer still performs the authoritative checks at call
  // time, so this list can never grant access by itself.
  return CAPABILITIES
    .filter((capability) => capability.roles.includes(ctx.role))
    .map((capability) => ({
      tool: capability.tool,
      label: capability.label,
      prompt: capability.prompt,
      risk: capability.risk,
      level: capability.level,
      confirmation: !!capability.confirmation
    }));
}

module.exports = {
  tools: {
    ...academicTools,
    // Confirmed write/navigation actions share the exact permission matrix and
    // domain services the UI uses. Their third argument is the engine's
    // { confirmed: true } commit pass.
    ...actionTools,
    list_notifications: listNotifications,
    mark_notifications_read: markNotificationsRead,
    school_health_check: schoolHealthCheck,
    report_preview: reportPreview,
    self_profile: selfProfile, self_marks: selfMarks, self_performance: selfPerformance,
    self_attendance: selfAttendance, self_subjects: selfSubjects, self_history: selfHistory,
    self_practice: async (ctx) => {
      const s = ctx.student;
      const quizzes = await PracticeQuiz.find({ schoolId: ctx.schoolId, studentId: s.studentId, status: 'completed' })
        .sort({ createdAt: -1 }).limit(MAX_ROWS).select('subject topic percentage difficulty createdAt').lean();
      const best = quizzes.reduce((a, q) => (q.percentage != null && q.percentage > (a || 0) ? q.percentage : a), null);
      return makeResult({
        tool: 'self_practice', affected: quizzes.length,
        summary: quizzes.length ? `${quizzes.length} completed practice quiz(zes); best score ${best == null ? 'n/a' : best + '%'}.` : 'No completed practice quizzes yet.',
        blocks: quizzes.length ? [{
          type: 'table', title: 'Practice quizzes', columns: ['Subject', 'Topic', 'Score', 'Difficulty'],
          rows: quizzes.map(q => [q.subject, q.topic, q.percentage == null ? '—' : `${q.percentage}%`, q.difficulty])
        }] : [{ type: 'insight', title: 'Practice', tone: 'info', lines: ['No completed practice quizzes yet. Try Learning → Practice Quiz to self-test a topic.'] }]
      });
    },
    my_class: myClass, my_subject_marks: mySubjectMarks, at_risk: atRisk,
    search_students: searchStudents, get_student: getStudent, get_student_history: getStudentHistory,
    admissions: admissionsTool, transfers: transfersTool, data_quality: dataQuality,
    school_performance: schoolPerformance, attendance_analysis: attendanceAnalysis,
    enrollment_analysis: enrollmentAnalysis, school_overview: schoolOverview, export_preview: exportPreview,
    feature_help: async (ctx, args) => {
      const feature = explainFeature(args.term, ctx.role);
      if (!feature) {
        return makeResult({
          tool: 'feature_help', affected: 0,
          summary: `I can explain any EduProject feature for a ${ctx.role}. Ask how to use a specific menu or workflow.`,
          blocks: [{ type: 'guide', items: [{ title: 'How to use EduProject', body: 'Ask me things like "How do I request leave?", "Where is my report card?", or "How does promotion work?" and I will point you to the right page.' }] }]
        });
      }
      return makeResult({
        tool: 'feature_help', affected: 0,
        summary: `${feature.name}: ${feature.purpose} Location: ${feature.location}.`,
        blocks: [{ type: 'guide', items: [{ title: feature.name, body: `${feature.purpose} ${feature.location ? `You can find it under “${feature.location}”.` : ''}` }] }]
      });
    }
  },
  availableTools,
  makeResult,
  denied,
  teacherScope
};