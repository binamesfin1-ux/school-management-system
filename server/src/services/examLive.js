const { ExamQuestion, ExamSession, Student } = require('../models');

// Compute a student's CURRENT (non-final) score from their saved tempAnswers,
// without submitting/finalizing the session. Used by the admin live monitor and
// the student's in-progress view. Returns per-question correctness too.
async function computeLiveProgress(sessionId) {
  const session = await ExamSession.findById(sessionId);
  if (!session) return null;
  const questions = await ExamQuestion.find({ examId: session.examId });
  const savedAnswers = session.tempAnswers || {};
  const student = await Student.findOne({ schoolId: session.schoolId, studentId: session.studentId });

  let earned = 0;
  let total = 0;
  let answered = 0;
  const perQuestion = [];

  for (const q of questions) {
    const rawAnswer = savedAnswers[String(q._id)];
    const studentAnswer = (rawAnswer === null || rawAnswer === undefined || rawAnswer === '')
      ? ''
      : String(rawAnswer).trim();
    let isCorrect = false;

    if (q.questionType === 'text') {
      const correct = q.correctAnswer || '';
      isCorrect = studentAnswer.length > 0 && correct && studentAnswer.toLowerCase() === String(correct).trim().toLowerCase();
    } else {
      const opts = q.options || [];
      const correctRaw = String(q.correctAnswer || '').trim();
      let correctIdx = opts.findIndex(o => String(o).toString().trim().toLowerCase() === correctRaw.toLowerCase());
      if (correctIdx < 0 && /^\d+$/.test(correctRaw) && Number(correctRaw) >= 0 && Number(correctRaw) < opts.length) {
        correctIdx = Number(correctRaw);
      }
      const studentIdx = parseInt(studentAnswer, 10);
      isCorrect = Number.isInteger(studentIdx) && studentIdx === correctIdx;
    }

    if (studentAnswer !== '') answered += 1;
    const pointsEarned = isCorrect ? q.points : 0;
    earned += pointsEarned;
    total += q.points;
    perQuestion.push({ questionId: q._id, answered: studentAnswer !== '', isCorrect, pointsEarned, points: q.points });
  }

  const score = total > 0 ? Math.round((earned / total) * 10000) / 100 : 0;

  const elapsedSeconds = session.status === 'in_progress'
    ? Math.max(
      session.activeElapsedSeconds || 0,
      Math.floor((Date.now() - new Date(session.startTime).getTime()) / 1000)
    )
    : (session.activeElapsedSeconds || 0);

  return {
    sessionId,
    examId: session.examId,
    studentId: session.studentId,
    // Mongo id of the student record, so the live monitor can open the file
    // (with its attached camera evidence) without another lookup.
    studentObjectId: student ? String(student._id) : '',
    studentName: student ? `${student.firstName} ${student.lastName}` : session.studentId,
    grade: student ? student.grade : null,
    section: student ? student.section : null,
    status: session.status,
    score,
    earned,
    total,
    answered,
    totalQuestions: questions.length,
    cheatFlags: session.cheatFlags || 0,
    cheatEvents: (session.cheatEvents || []).map((raw) => {
      const ev = raw && typeof raw.toObject === 'function' ? raw.toObject() : { ...raw };
      ev.evidenceUrl = ev.evidenceFile
        ? `/api/exams/proctor/evidence/${session._id}/${encodeURIComponent(ev.evidenceFile)}`
        : '';
      return ev;
    }),
    // Calculator usage, reported separately from cheatFlags so an invigilator
    // can see who opened it without it counting towards the 10-strike
    // auto-submit. Never includes password attempts.
    calculatorUnlocked: !!session.calculatorUnlocked,
    calculatorUnlocks: session.calculatorUnlocks || 0,
    activeElapsedSeconds: session.activeElapsedSeconds || 0,
    elapsedSeconds,
    startTime: session.startTime,
    startTimeISO: session.startTime.toISOString(),
    final: session.status === 'submitted'
  };
}

// Build the full live board for an exam: each participant + their live progress.
async function computeLiveBoard(examId) {
  const sessions = await ExamSession.find({ examId }).sort({ startTime: 1 });
  const rows = [];
  for (const s of sessions) {
    const p = await computeLiveProgress(s._id);
    if (p) rows.push(p);
  }
  return rows;
}

module.exports = { computeLiveProgress, computeLiveBoard };
