const { Exam, ExamQuestion, ExamSession, ExamAnswer } = require('../models');
const { archiveExamToBankSafe } = require('./examArchive');

// ---------- Exam scheduling ----------
// An exam can be scheduled to open and close on its own. Rather than depending
// on a background timer that only runs while some process happens to be alive,
// the transition is evaluated lazily: any read of the exam asks "should this
// have opened or closed by now?" and applies it if so. That way an exam opens on
// time even if the server was restarted in the middle of the night, and there
// is no poller to leak if the feature is never used.

// Applies due schedule transitions to one exam and reports what changed.
// Safe to call on every read: it only writes when the exam is actually out of
// step with its schedule.
async function applySchedule(exam, now = new Date()) {
  if (!exam || exam.status === 'deleted') return { changed: false };

  const startDue = exam.scheduledStart && new Date(exam.scheduledStart).getTime() <= now.getTime();
  const endDue = exam.scheduledEnd && new Date(exam.scheduledEnd).getTime() <= now.getTime();

  // Both can already be true at once: a window that opened and closed while
  // nobody read the exam (an overnight deployment, or a teacher who scheduled a
  // one-hour slot for tomorrow by mistake). Settle on "closed" in a single pass
  // instead of briefly advertising a finished exam as open.
  if (startDue && exam.status === 'pending') {
    exam.status = endDue ? 'closed' : 'active';
    exam.startedAt = exam.startedAt || now;
    if (endDue) exam.endedAt = exam.endedAt || now;
    await exam.save();
    if (endDue) await archiveExamToBankSafe(exam._id);
    return { changed: true, opened: !endDue, closed: endDue };
  }

  // Past the closing time. Existing sessions are deliberately left running: the
  // student's own endTime is what should stop them, and yanking a paper out from
  // under someone mid-question loses their work. This only blocks new starts.
  if (endDue && exam.status === 'active') {
    exam.status = 'closed';
    exam.endedAt = exam.endedAt || now;
    await exam.save();
    await archiveExamToBankSafe(exam._id);
    return { changed: true, closed: true };
  }

  return { changed: false };
}

// Applies schedule transitions across a list of exams, returning the ones that
// changed. Used by the student list and the admin list so neither can show an
// exam as "pending" after it should have opened.
async function applyScheduleBulk(exams, now = new Date()) {
  const touched = [];
  for (const exam of exams) {
    // Sequential on purpose: these are single-document saves and the lists are
    // small, so a fan-out of writes would buy nothing.
    const res = await applySchedule(exam, now);
    if (res.changed) touched.push({ exam, ...res });
  }
  return touched;
}

// ---------- Item analytics ----------
// Below this many submissions the numbers are noise, so the endpoint refuses to
// present them. Ten is a deliberately conservative floor: with fewer, a single
// student can swing a "difficulty" figure by ten points.
const MIN_SUBMISSIONS_FOR_ANALYTICS = 10;

// Traditional banding of an observed correct-rate (p-value) into a difficulty
// label. p is the proportion who answered correctly, so LOW p is a HARD
// question. A textbook item that 95% pass is not measuring anything.
function bandFor(pValue) {
  if (pValue >= 0.85) return 'easy';
  if (pValue >= 0.4) return 'medium';
  return 'hard';
}

// Upper/lower 27% discrimination. Comparing the strongest and weakest thirds is
// the standard classroom check for whether a question separates students who
// understand the topic from those who guessed.
//
// `ranked` is the whole cohort already ordered best-score-first, so the thirds
// are decided once and shared by every question. The split is by session, not by
// question: a student stays in the same third for every item, which is what
// makes the difference meaningful.
function discriminationFor(answers, ranked, minSubmissions) {
  const total = ranked.length;
  if (total < minSubmissions) return null;

  const third = Math.max(1, Math.floor(total / 3));
  const upperIds = new Set(ranked.slice(0, third).map(e => String(e.id)));
  const lowerIds = new Set(ranked.slice(-third).map(e => String(e.id)));

  let upperCorrect = 0;
  let lowerCorrect = 0;
  let upperN = 0;
  let lowerN = 0;

  for (const a of answers) {
    const sid = String(a.sessionId);
    if (upperIds.has(sid)) { upperN += 1; if (a.isCorrect) upperCorrect += 1; }
    if (lowerIds.has(sid)) { lowerN += 1; if (a.isCorrect) lowerCorrect += 1; }
  }

  if (upperN === 0 || lowerN === 0) return null;
  const upperRate = upperCorrect / upperN;
  const lowerRate = lowerCorrect / lowerN;

  return {
    upperRate: round(upperRate * 100),
    lowerRate: round(lowerRate * 100),
    // Positive means the question behaved: strong students did better. Zero or
    // negative means it is either too easy or ambiguous enough that guessing
    // scores as well as knowing.
    discrimination: round(upperRate - lowerRate)
  };
}

function round(n) {
  return Math.round(n * 100) / 100;
}

// Per-question statistics for one exam, from the ExamAnswer rows grading already
// wrote. Returns null-ish data plus `sufficient: false` when too few students
// have submitted, so the caller can show an honest message instead of numbers.
async function computeItemAnalytics(examId, { minSubmissions = MIN_SUBMISSIONS_FOR_ANALYTICS } = {}) {
  const exam = await Exam.findById(examId);
  if (!exam) return null;

  const questions = await ExamQuestion.find({ examId: exam._id });
  const sessions = await ExamSession.find({ examId: exam._id, status: 'submitted' });
  const sessionIds = sessions.map(s => s._id);
  const answers = sessionIds.length
    ? await ExamAnswer.find({ sessionId: { $in: sessionIds } })
    : [];

  const submissionCount = sessions.length;
  const sufficient = submissionCount >= minSubmissions;

  // Rank students by total exam score so the 27% split has an ordering. Done
  // once for the whole exam rather than per question.
  const ranked = [...sessions]
    .map(s => ({ id: s._id, score: s.score || 0 }))
    .sort((a, b) => b.score - a.score);

  // answersByQuestion: questionId -> rows
  const byQuestion = new Map();
  for (const a of answers) {
    const key = String(a.questionId);
    if (!byQuestion.has(key)) byQuestion.set(key, []);
    byQuestion.get(key).push(a);
  }

  const rows = questions.map((q, index) => {
    const qAnswers = byQuestion.get(String(q._id)) || [];
    const correct = qAnswers.filter(a => a.isCorrect).length;
    const answered = qAnswers.filter(a => String(a.studentAnswer || '').trim() !== '').length;
    const pValue = qAnswers.length > 0 ? correct / qAnswers.length : 0;

    // Distractor analysis: for MCQs, which option collected the wrong answers.
    // An option almost nobody picks is dead weight; an option that beats the
    // correct one is a badly worded question.
    let distractorAnalysis = null;
    if (q.questionType === 'mcq' && (q.options || []).length > 0) {
      const correctIdx = resolveCorrectIndex(q);
      const counts = Array.from({ length: q.options.length }, () => 0);
      for (const a of qAnswers) {
        const idx = parseInt(String(a.studentAnswer), 10);
        if (Number.isInteger(idx) && idx >= 0 && idx < counts.length) counts[idx] += 1;
      }
      distractorAnalysis = q.options.map((label, i) => ({
        index: i,
        label,
        count: counts[i],
        share: qAnswers.length > 0 ? round((counts[i] / qAnswers.length) * 100) : 0,
        isCorrect: i === correctIdx
      }));
    }

    const discrimination = discriminationFor(qAnswers, ranked, minSubmissions);

    return {
      questionId: q._id,
      number: index + 1,
      questionText: q.questionText,
      questionType: q.questionType,
      options: q.options || [],
      correctAnswer: q.correctAnswer,
      points: q.points,
      responses: qAnswers.length,
      answered,
      correct,
      // p-value, the share who got it right. Reported as a percentage too
      // because a bare 0.42 is easy to misread.
      pValue: round(pValue),
      pPercent: round(pValue * 100),
      difficulty: sufficient ? bandFor(pValue) : null,
      discrimination,
      distractorAnalysis
    };
  });

  // A whole-paper view, which is often more actionable than the per-question
  // detail: how much of the paper nobody could answer.
  const weak = sufficient ? rows.filter(r => r.pValue < 0.3).length : 0;
  const easy = sufficient ? rows.filter(r => r.pValue >= 0.85).length : 0;
  const flagged = sufficient ? rows.filter(r => r.discrimination && r.discrimination.discrimination <= 0.1).length : 0;

  return {
    exam: { _id: exam._id, title: exam.title, gradeLevel: exam.gradeLevel, subjectId: exam.subjectId },
    submissionCount,
    minSubmissions,
    sufficient,
    summary: {
      questionCount: rows.length,
      averageP: rows.length ? round(rows.reduce((a, r) => a + r.pValue, 0) / rows.length) : 0,
      hardCount: weak,
      easyCount: easy,
      // Questions that strong and weak students answered about the same. Usually
      // ambiguous wording rather than a genuinely hard item.
      lowDiscriminationCount: flagged
    },
    questions: rows
  };
}

// MCQ correct answers may be stored as an option index or as the option's text.
// Both forms already exist in the data, so resolve the same way grading does.
function resolveCorrectIndex(q) {
  const opts = q.options || [];
  const raw = String(q.correctAnswer || '').trim();
  let idx = opts.findIndex(o => String(o).toString().trim().toLowerCase() === raw.toLowerCase());
  if (idx < 0 && /^\d+$/.test(raw) && Number(raw) >= 0 && Number(raw) < opts.length) {
    idx = Number(raw);
  }
  return idx;
}

module.exports = {
  applySchedule,
  applyScheduleBulk,
  computeItemAnalytics,
  bandFor,
  MIN_SUBMISSIONS_FOR_ANALYTICS
};