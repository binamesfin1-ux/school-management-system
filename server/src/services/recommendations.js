// Personalized academic goal and study-plan recommendations.
//
// This is a deterministic engine, not a black box. It reads only the signed-in
// student's own data (subjects, marks, attendance, the exam-day timetable and
// the goals/tasks they already have) and turns it into a small set of concrete,
// actionable suggestions. Nothing here predicts a score or invents a target:
//
//   - A subject target is only ever the school's own pass mark, never a made-up
//     number.
//   - A single result is labelled as limited evidence, not as a trend.
//   - When there is no data at all, the suggestions are explicitly starter
//     suggestions rather than personalized ones.
//
// BnexusAI may later phrase an explanation (see routes/planner.js), but the
// advice itself is produced here and stands on its own if the model is offline.

const crypto = require('crypto');
const {
  Student, Subject, Mark, Exam, ExamSession, ExamSchedule, Attendance,
  StudentGoal, PlannerTask, StudyPlan, RecommendationState
} = require('../models');
const { defaultPassMark, passMarkFor } = require('./passMark');

const DAY_MS = 24 * 60 * 60 * 1000;
const UPCOMING_WINDOW_DAYS = 45;
const EXAM_PREP_WINDOW_DAYS = 21;
const ATTENDANCE_MIN_DAYS = 10;
const ATTENDANCE_LOW_RATE = 80;
const STRENGTH_MARGIN = 15;
const MAX_RECOMMENDATIONS = 8;

function round2(n) {
  return n === null || n === undefined ? null : Math.round(n * 100) / 100;
}

async function getPassMark(schoolId, grade) {
  return passMarkFor(schoolId, grade);
}

// A student's own subject rows, matching the report card and analytics so every
// screen agrees about the same subject. A subject with no mark reads as null,
// never as zero.
async function subjectRowsFor(schoolId, student) {
  const filter = { schoolId, gradeLevel: student.grade };
  if (student.grade > 10 && student.stream) filter.stream = student.stream;
  const subjects = await Subject.find(filter).lean();
  const marks = await Mark.find({ schoolId, studentId: student.studentId }).lean();

  // How much of each subject's contributing exam weight has actually been sat.
  // An exam counts toward the overall mark when it is flagged includeInFinalMark,
  // and its maxMarks doubles as its weight (a subject's weights add up to 100).
  const subjectIds = subjects.map(s => s._id);
  const exams = subjectIds.length
    ? await Exam.find({ schoolId, subjectId: { $in: subjectIds }, includeInFinalMark: true })
      .select('subjectId semester academicYear maxMarks weight').lean()
    : [];
  let submittedExamIds = new Set();
  if (exams.length) {
    const sessions = await ExamSession.find({
      examId: { $in: exams.map(e => e._id) },
      studentId: student.studentId,
      status: 'submitted',
      score: { $ne: null }
    }).select('examId').lean();
    submittedExamIds = new Set(sessions.map(s => String(s.examId)));
  }

  const coverageFor = (subjectId, semester, academicYear) => {
    const key = `${subjectId}|${semester || 1}|${academicYear || ''}`;
    let total = 0;
    let sat = 0;
    for (const e of exams) {
      if (`${e.subjectId}|${e.semester || 1}|${e.academicYear || ''}` !== key) continue;
      const w = (e.weight !== null && e.weight !== undefined && Number.isFinite(Number(e.weight)))
        ? Number(e.weight)
        : (e.maxMarks > 0 ? e.maxMarks : 0);
      total += w;
      if (submittedExamIds.has(String(e._id))) sat += w;
    }
    return { total, sat };
  };

  return subjects.map((subj) => {
    const subs = marks.filter(m => String(m.subjectId) === String(subj._id));
    const sem1 = subs.find(m => m.semester === 1);
    const sem2 = subs.find(m => m.semester === 2);
    const s1 = sem1 && sem1.score !== null ? sem1.score : null;
    const s2 = sem2 && sem2.score !== null ? sem2.score : null;
    let score = null;
    if (s1 !== null && s2 !== null) score = (s1 + s2) / 2;
    else if (s1 !== null) score = s1;
    else if (s2 !== null) score = s2;
    const sources = subs.filter(m => m.score !== null).map(m => m.scoreSource);

    // A semester's mark is "decided" once it is final: either a teacher entered
    // it by hand, or every contributing exam has been sat so the weights add up
    // to the whole hundred. Until then a goal based on it is left active -- the
    // number is real but not yet the official result.
    const decidedFor = (mark) => {
      if (!mark) return false;
      if (mark.manualScore !== null && mark.manualScore !== undefined) return true;
      const { total, sat } = coverageFor(String(subj._id), mark.semester, mark.academicYear);
      return total > 0 && sat >= total;
    };
    const sem1Decided = s1 !== null && decidedFor(sem1);
    const sem2Decided = s2 !== null && decidedFor(sem2);
    let decided;
    if (s1 !== null && s2 !== null) decided = sem1Decided && sem2Decided;
    else if (s1 !== null) decided = sem1Decided;
    else if (s2 !== null) decided = sem2Decided;
    else decided = false;

    return {
      subjectId: String(subj._id),
      name: subj.name,
      isEes: !!subj.isEes,
      sem1: s1,
      sem2: s2,
      score: round2(score),
      scoreSource: sources.includes('manual') ? 'manual' : (sources.includes('exam') ? 'exam' : 'none'),
      decided,
      sem1Decided,
      sem2Decided
    };
  });
}

function semesterLabel(row) {
  if (row.sem1 !== null && row.sem2 !== null) return 'average';
  if (row.sem1 !== null) return 'Semester 1';
  if (row.sem2 !== null) return 'Semester 2';
  return '';
}

// Attendance tally for one student, mirroring services/reportCard.js so the
// numbers a student sees here match the report card.
async function attendanceFor(schoolId, studentId, academicYear) {
  const query = { schoolId, studentId };
  const match = String(academicYear || '').match(/(\d{4})/);
  if (match) query.date = { $regex: `^${match[1]}` };
  const docs = await Attendance.find(query).select('status').lean();
  const tally = { present: 0, total: docs.length, rate: null };
  for (const d of docs) if (d.status === 'present') tally.present++;
  if (tally.total > 0) tally.rate = Math.round((tally.present / tally.total) * 100);
  return tally;
}

function startOfDay(d) {
  const x = new Date(d);
  return new Date(x.getFullYear(), x.getMonth(), x.getDate());
}

function daysUntil(date, now) {
  return Math.round((startOfDay(date).getTime() - startOfDay(now).getTime()) / DAY_MS);
}

// Everything the engine needs, in one place. Read-only.
async function buildStudentData({ schoolId, studentId, now = new Date() }) {
  const student = await Student.findOne({ schoolId, studentId }).lean();
  if (!student) return null;

  const [rows, passMark, attendance, schedules, goals, tasks, plans] = await Promise.all([
    subjectRowsFor(schoolId, student),
    getPassMark(schoolId, student.grade),
    attendanceFor(schoolId, studentId, student.academicYear),
    ExamSchedule.find({ schoolId, gradeLevel: student.grade, date: { $gte: startOfDay(now) } })
      .sort({ date: 1 }).lean(),
    StudentGoal.find({ schoolId, studentId }).sort({ createdAt: -1 }).lean(),
    PlannerTask.find({ schoolId, studentId }).sort({ dueDate: 1, createdAt: 1 }).lean(),
    StudyPlan.find({ schoolId, studentId }).sort({ createdAt: -1 }).lean()
  ]);

  const upcomingExams = schedules
    .map(s => ({
      title: s.title,
      subject: s.subject || '',
      date: s.date,
      startTime: s.startTime || '',
      portion: [s.portionStart, s.portionEnd].filter(Boolean).join(' – '),
      daysUntil: daysUntil(s.date, now)
    }))
    .filter(e => e.daysUntil >= 0 && e.daysUntil <= UPCOMING_WINDOW_DAYS);

  const scored = rows.filter(r => r.score !== null);
  const overallAvg = scored.length
    ? round2(scored.reduce((a, r) => a + r.score, 0) / scored.length)
    : null;
  const eesAllRows = rows.filter(r => r.isEes);
  const eesRows = eesAllRows.filter(r => r.score !== null);
  const eesAvg = (eesRows.length && eesRows.length === eesAllRows.length)
    ? round2(eesRows.reduce((a, r) => a + r.score, 0) / eesRows.length)
    : null;
  const usesEes = student.grade >= 11 && rows.some(r => r.isEes);
  const evaluationAvg = usesEes ? eesAvg : overallAvg;

  // An average is only "decided" when every mark that feeds it is final, so a
  // goal cannot be won on a half-finished set of papers.
  const overallDecided = scored.length > 0 && scored.every(r => r.decided);
  const eesDecided = eesAllRows.length > 0 && eesAllRows.every(r => r.score !== null && r.decided);
  const evaluationDecided = usesEes ? eesDecided : overallDecided;

  return {
    now,
    student: {
      grade: student.grade,
      section: student.section,
      stream: student.stream || null,
      academicYear: student.academicYear || '',
      firstName: student.firstName || ''
    },
    passMark,
    subjectRows: rows,
    scoredRows: scored.sort((a, b) => a.score - b.score),
    recordedCount: scored.length,
    subjectCount: rows.length,
    overallAvg,
    eesAvg,
    evaluationAvg,
    overallDecided,
    eesDecided,
    evaluationDecided,
    attendance,
    upcomingExams,
    goals,
    tasks,
    plans
  };
}

// A fingerprint of the academic situation. Dismissals are stored with the hash
// they were made under, so a recommendation stays hidden until a new result or
// upcoming exam arrives -- then it is allowed to surface again.
function contextHashFor(data) {
  const parts = [
    data.recordedCount,
    data.scoredRows.map(r => `${r.subjectId}:${r.score}`).sort().join(','),
    data.upcomingExams.map(e => `${e.title}|${e.subject}|${new Date(e.date).toISOString().slice(0, 10)}`).sort().join(','),
    data.goals.filter(g => g.status === 'active').map(g => String(g._id)).sort().join(','),
    data.tasks.filter(t => t.status === 'todo').length
  ];
  return crypto.createHash('sha1').update(parts.join('~')).digest('hex').slice(0, 16);
}

// Fill in the common fields and, when a suggestion rests on a single result,
// say so in the reason instead of presenting it as a settled trend.
function shape(data, opts) {
  const { limitedEvidenceDone, ...rec } = opts;
  const limited = !!rec.limitedEvidence && !limitedEvidenceDone;
  if (limited) {
    rec.limitedEvidence = true;
    rec.reason = `${rec.reason} This is based on a single result, so treat it as a starting point rather than a firm trend.`;
  } else {
    rec.limitedEvidence = false;
  }
  return rec;
}

// The core rules. Pure: given the data and the stored states it always returns
// the same list, so it is easy to test and reason about.
function computeRecommendations(data, states = []) {
  const recs = [];
  const hash = contextHashFor(data);
  const activeGoals = data.goals.filter(g => g.status === 'active');
  const goalSubjects = new Set(activeGoals.filter(g => g.subject).map(g => String(g.subject)));
  const singleResult = data.recordedCount === 1;
  const pass = data.passMark;

  // Scenario D: a paper is coming up and no result exists for it yet.
  for (const exam of data.upcomingExams) {
    if (exam.daysUntil > EXAM_PREP_WINDOW_DAYS) continue;
    const key = `exam:prep:${exam.title.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${new Date(exam.date).toISOString().slice(0, 10)}`;
    const when = exam.daysUntil === 0 ? 'today' : `in ${exam.daysUntil} day${exam.daysUntil === 1 ? '' : 's'}`;
    const portion = exam.portion ? ` covering ${exam.portion}` : '';
    recs.push(shape(data, {
      key,
      type: 'exam_prep',
      title: `Prepare for ${exam.title}`,
      reason: `${exam.title}${exam.subject ? ` (${exam.subject})` : ''} is ${when}${portion}. There is no result for this paper yet, so spread a few revision sessions out before the day.`,
      evidence: 'exam',
      evidenceLabel: `Upcoming exam on ${new Date(exam.date).toLocaleDateString()}`,
      subject: exam.subject || '',
      priority: 0,
      limitedEvidenceDone: true,
      suggestedGoal: {
        type: 'revision_completion',
        subject: exam.subject || '',
        title: `Revise 3 times before ${exam.title}`,
        targetValue: 3,
        baselineValue: 0,
        unit: 'sessions'
      },
      suggestedTasks: [
        { title: `Review notes for ${exam.title}`, subject: exam.subject || '', durationMinutes: 40, dueDateOffsetDays: Math.max(0, exam.daysUntil - 7) },
        { title: `Practice questions for ${exam.title}`, subject: exam.subject || '', durationMinutes: 40, dueDateOffsetDays: Math.max(0, exam.daysUntil - 3) },
        { title: `Final recap before ${exam.title}`, subject: exam.subject || '', durationMinutes: 30, dueDateOffsetDays: Math.max(0, exam.daysUntil - 1) }
      ],
      meta: { examTitle: exam.title, daysUntil: exam.daysUntil }
    }));
  }

  // Scenario B/C: subjects below the school's pass mark need attention.
  for (const row of data.scoredRows) {
    if (goalSubjects.has(row.subjectId)) continue; // already covered by a goal
    if (row.score < pass) {
      recs.push(shape(data, {
        key: `subject:focus:${row.subjectId}`,
        type: 'subject_focus',
        title: `Focus on ${row.name}`,
        reason: `Your ${semesterLabel(row)} ${row.name} result is ${row.score}, below the ${pass} pass mark for your grade.`,
        evidence: 'data',
        evidenceLabel: `${row.name}: ${row.score} vs pass mark ${pass}`,
        subject: row.subjectId,
        subjectName: row.name,
        priority: 1,
        limitedEvidenceDone: !singleResult,
        limitedEvidence: singleResult,
        suggestedGoal: {
          type: 'subject_target',
          subject: row.subjectId,
          title: `Reach the pass mark in ${row.name}`,
          targetValue: pass,
          baselineValue: row.score,
          unit: 'score'
        },
        suggestedTasks: [
          { title: `Revise a weak topic in ${row.name}`, subject: row.subjectId, durationMinutes: 30, dueDateOffsetDays: 2 },
          { title: `Practice questions in ${row.name}`, subject: row.subjectId, durationMinutes: 30, dueDateOffsetDays: 5 },
          { title: `Check progress in ${row.name}`, subject: row.subjectId, durationMinutes: 20, dueDateOffsetDays: 9 }
        ]
      }));
    } else if (row.score >= pass + STRENGTH_MARGIN) {
      recs.push(shape(data, {
        key: `subject:strength:${row.subjectId}`,
        type: 'subject_strength',
        title: `Keep ${row.name} steady`,
        reason: `${row.name} is one of your stronger subjects at ${row.score}. A short session now keeps it there.`,
        evidence: 'data',
        evidenceLabel: `${row.name}: ${row.score} (above pass mark ${pass})`,
        subject: row.subjectId,
        subjectName: row.name,
        priority: 5,
        limitedEvidenceDone: !singleResult,
        limitedEvidence: singleResult,
        suggestedGoal: null,
        suggestedTasks: [
          { title: `Light revision in ${row.name}`, subject: row.subjectId, durationMinutes: 25, dueDateOffsetDays: 3 }
        ]
      }));
    }
  }

  // Scenario C: goals exist but have not been broken into sessions yet.
  for (const goal of activeGoals) {
    const hasTasks = data.tasks.some(t => String(t.goalId || '') === String(goal._id));
    if (hasTasks) continue;
    const subjectName = data.subjectRows.find(r => r.subjectId === String(goal.subject))?.name || '';
    recs.push(shape(data, {
      key: `goal:step:${goal._id}`,
      type: 'goal_step',
      title: `Break "${goal.title}" into sessions`,
      reason: `You set the goal "${goal.title}" but have not planned any sessions for it yet. Add a few so it moves forward.`,
      evidence: 'goal',
      evidenceLabel: `Your goal: ${goal.title}`,
      subject: goal.subject || '',
      subjectName,
      priority: 2,
      limitedEvidenceDone: true,
      suggestedGoal: null,
      suggestedTasks: [
        { title: `Plan a session for "${goal.title}"`, subject: goal.subject || '', durationMinutes: 30, dueDateOffsetDays: 1 },
        { title: `Session 1 for "${goal.title}"`, subject: goal.subject || '', durationMinutes: 30, dueDateOffsetDays: 3 },
        { title: `Session 2 for "${goal.title}"`, subject: goal.subject || '', durationMinutes: 30, dueDateOffsetDays: 6 }
      ]
    }));
  }

  // Scenario A/B: attendance worth improving, phrased as a controllable habit.
  if (data.attendance.total >= ATTENDANCE_MIN_DAYS && data.attendance.rate !== null && data.attendance.rate < ATTENDANCE_LOW_RATE) {
    recs.push(shape(data, {
      key: 'consistency:attendance',
      type: 'consistency',
      title: 'Build a steadier study routine',
      reason: `You were present on ${data.attendance.rate}% of recorded days so far. A regular study slot is easier to keep than last-minute catch-up.`,
      evidence: 'data',
      evidenceLabel: `Attendance ${data.attendance.rate}% across ${data.attendance.total} days`,
      subject: '',
      priority: 3,
      limitedEvidenceDone: true,
      suggestedGoal: {
        type: 'study_consistency',
        subject: '',
        title: 'Study 3 times this week',
        targetValue: 3,
        baselineValue: 0,
        unit: 'sessions'
      },
      suggestedTasks: [
        { title: 'Study session 1', subject: '', durationMinutes: 30, dueDateOffsetDays: 1 },
        { title: 'Study session 2', subject: '', durationMinutes: 30, dueDateOffsetDays: 3 },
        { title: 'Study session 3', subject: '', durationMinutes: 30, dueDateOffsetDays: 5 }
      ]
    }));
  }

  // Scenario A: no results at all -- explicitly a starter suggestion.
  if (data.recordedCount === 0) {
    recs.push(shape(data, {
      key: 'starter:first-goal',
      type: 'set_goal',
      title: 'Set your first study goal',
      reason: "You don't have any recorded results yet, so this is a general starting point rather than a personal prediction. Pick a goal you control, like studying a subject a few times a week.",
      evidence: 'starter',
      evidenceLabel: 'No results recorded yet',
      subject: '',
      priority: 4,
      limitedEvidenceDone: true,
      suggestedGoal: {
        type: 'study_consistency',
        subject: '',
        title: 'Study 3 times this week',
        targetValue: 3,
        baselineValue: 0,
        unit: 'sessions'
      },
      suggestedTasks: [
        { title: 'Choose two subjects to focus on', subject: '', durationMinutes: 15, dueDateOffsetDays: 1 },
        { title: 'Study session 1', subject: '', durationMinutes: 30, dueDateOffsetDays: 2 },
        { title: 'Study session 2', subject: '', durationMinutes: 30, dueDateOffsetDays: 4 },
        { title: 'Study session 3', subject: '', durationMinutes: 30, dueDateOffsetDays: 6 }
      ]
    }));
  }

  // Drop anything the student dismissed or accepted, then sort by priority and
  // de-duplicate by key.
  //
  // A dismissal is pinned to the academic context it was made under: a new
  // result or upcoming exam changes the hash, so the advice is allowed to
  // resurface. An acceptance is different -- the goal or tasks now exist, so it
  // stays hidden until the student removes what they created (or revisits it).
  const accepted = new Set();
  const dismissed = new Set();
  for (const s of states) {
    if (s.status === 'accepted') accepted.add(s.recKey);
    else if (s.contextHash === hash) dismissed.add(s.recKey);
  }

  const seen = new Set();
  return recs
    .filter(r => !accepted.has(r.key) && !dismissed.has(r.key) && !seen.has(r.key) && seen.add(r.key))
    .sort((a, b) => (a.priority - b.priority) || a.title.localeCompare(b.title))
    .slice(0, MAX_RECOMMENDATIONS);
}

function summarize(data, recs, hash) {
  const activeGoals = data.goals.filter(g => g.status === 'active');
  const openTasks = data.tasks.filter(t => t.status === 'todo');
  const weakest = data.scoredRows[0] || null;
  const strongest = data.scoredRows[data.scoredRows.length - 1] || null;
  const scenarios = [];
  if (data.recordedCount === 0) scenarios.push('no_results');
  if (data.recordedCount > 0) scenarios.push('has_results');
  if (activeGoals.length > 0) scenarios.push('has_goals');
  if (data.upcomingExams.length > 0) scenarios.push('upcoming_exams');
  return {
    contextHash: hash,
    scenarios,
    hasResults: data.recordedCount > 0,
    recordedCount: data.recordedCount,
    subjectCount: data.subjectCount,
    overallAverage: data.overallAvg,
    evaluationAverage: data.evaluationAvg,
    passMark: data.passMark,
    weakestSubject: weakest ? { name: weakest.name, score: weakest.score } : null,
    strongestSubject: strongest && data.recordedCount > 1 ? { name: strongest.name, score: strongest.score } : null,
    upcomingExamCount: data.upcomingExams.length,
    activeGoalCount: activeGoals.length,
    openTaskCount: openTasks.length,
    recommendationCount: recs.length
  };
}

async function buildForStudent({ schoolId, studentId, now = new Date() }) {
  const data = await buildStudentData({ schoolId, studentId, now });
  if (!data) return null;
  const states = await RecommendationState.find({ schoolId, studentId }).lean();
  const hash = contextHashFor(data);
  const recommendations = computeRecommendations(data, states);
  return { data, hash, recommendations, summary: summarize(data, recommendations, hash) };
}

// Rebuild a single recommendation from fresh data by its key. Used when the
// student accepts one, so the server -- not the client -- decides what gets saved.
async function findRecommendation({ schoolId, studentId, key, now = new Date() }) {
  const data = await buildStudentData({ schoolId, studentId, now });
  if (!data) return null;
  const all = computeRecommendations(data, []);
  return all.find(r => r.key === key) || null;
}

module.exports = {
  buildStudentData,
  contextHashFor,
  computeRecommendations,
  buildForStudent,
  findRecommendation,
  summarize,
  defaultPassMark,
  getPassMark,
  MAX_RECOMMENDATIONS
};
