const {
  ExamQuestion, ExamAnswer, BehaviorEvent, AuditLog
} = require('../models');
const { assessExamBehavior } = require('./behavior');
const { updateBehaviorScore } = require('./behavior');

async function gradeExam(session, exam, isAutoSubmit = false) {
  if (!session) return { score: null, earned: 0, total: 0 };
  if (session.status === 'submitted') return { score: session.score, earned: 0, total: 0 };

  const questions = await ExamQuestion.find({ examId: exam._id });
  let earned = 0;
  let total = 0;
  const savedAnswers = session.tempAnswers || {};

  const answers = [];

  for (const q of questions) {
    const rawAnswer = savedAnswers[String(q._id)];
    const studentAnswer = (rawAnswer === null || rawAnswer === undefined || rawAnswer === '')
      ? ''
      : String(rawAnswer).trim();
    let isCorrect = false;

    if (q.questionType === 'text') {
      const correct = q.correctAnswer || '';
      isCorrect = studentAnswer.length > 0 && correct && studentAnswer.toLowerCase() === correct.toString().trim().toLowerCase();
    } else {
      // MCQ: resolve the correct option to an index (correctAnswer may be stored as an
      // option index string OR as the option's text), then compare against the submitted index.
      const opts = q.options || [];
      const correctRaw = String(q.correctAnswer || '').trim();
      let correctIdx = opts.findIndex(o => String(o).toString().trim().toLowerCase() === correctRaw.toLowerCase());
      if (correctIdx < 0 && /^\d+$/.test(correctRaw) && Number(correctRaw) >= 0 && Number(correctRaw) < opts.length) {
        correctIdx = Number(correctRaw);
      }
      const studentIdx = parseInt(studentAnswer, 10);
      // correctIdx is -1 when the key is missing or matches no option. Without the
      // >= 0 guard a submitted "-1" would equal it and earn free points.
      isCorrect = correctIdx >= 0 && Number.isInteger(studentIdx) && studentIdx === correctIdx;
    }

    const pointsEarned = isCorrect ? q.points : 0;
    earned += pointsEarned;
    total += q.points;

    answers.push({
      sessionId: session._id,
      questionId: q._id,
      studentAnswer,
      isCorrect,
      pointsEarned
    });
  }

  await ExamAnswer.deleteMany({ sessionId: session._id });
  if (answers.length > 0) {
    await ExamAnswer.insertMany(answers);
  }

  const score = total > 0 ? Math.round((earned / total) * 10000) / 100 : 0;

  session.score = score;
  session.status = 'submitted';
  session.endTime = new Date();
  session.tempAnswers = null;
  await session.save();

  // Auto-calculate the final mark when the creator flagged this exam as
  // contributing. Recomputes examScore from every contributing exam rather than
  // adding to whatever was there, so retakes and toggles stay consistent.
  if (exam.subjectId && exam.includeInFinalMark !== false) {
    await integrateExamMark(session, exam, score);
  }

  // behavior impact from cheat flags
  const impact = assessExamBehavior(session.cheatFlags || 0);
  if (impact !== 0) {
    await updateBehaviorScore({
      schoolId: exam.schoolId,
      studentId: session.studentId,
      impact,
      description: `Exam submitted with ${session.cheatFlags || 0} cheat flag(s). Score: ${score}%`,
      eventType: 'exam_cheat'
    });
  }

  await BehaviorEvent.create({
    schoolId: exam.schoolId,
    studentId: session.studentId,
    eventType: 'system',
    impactScore: impact || 0,
    description: `Exam "${exam.title}" submitted. Score: ${score}%. Violations: ${session.cheatFlags || 0}`
  });

  await AuditLog.create({
    schoolId: exam.schoolId,
    actorType: 'system',
    action: 'exam_submit',
    targetType: 'exam_session',
    targetId: String(session._id),
    details: { examId: String(exam._id), score, cheatFlags: session.cheatFlags, isAutoSubmit }
  });

  return { score, earned, total };
}

async function integrateExamMark(session, exam, _scorePct) {
  const { syncExamMark } = require('./markScore');
  await syncExamMark({
    schoolId: exam.schoolId,
    studentId: session.studentId,
    subjectId: exam.subjectId,
    semester: exam.semester || 1,
    academicYear: exam.academicYear || ''
  });
}

module.exports = { gradeExam, integrateExamMark };
