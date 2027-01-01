// Filing an ended exam's paper into the question bank (item 17).
//
// A paper that has already been sat is proof a question works: it has a real
// difficulty, a real pass rate, and a real teacher behind it. So the moment an
// exam closes, every question on it is filed back into the bank — marked shared
// so any school can draw on it, which is the point of a platform pool.
//
// Closing can happen from four different places (a manual status change, a
// socket "stop", the countdown timer, and the lazy schedule reader) and any of
// them may run twice for the same exam (reopen, then close again). The write is
// therefore keyed on `sourceExamQid` and idempotent: a question already filed is
// never filed twice.

const { Exam, ExamQuestion, QuestionBank } = require('../models');

const KNOWN_DIFFICULTY = ['easy', 'medium', 'hard'];

async function archiveExamToBank(examOrId) {
  const exam = typeof examOrId === 'object' && examOrId !== null
    ? examOrId
    : await Exam.findById(examOrId);
  if (!exam || exam.status !== 'closed') return { archived: 0, skipped: 0 };

  const questions = await ExamQuestion.find({ examId: exam._id });
  if (questions.length === 0) return { archived: 0, skipped: 0 };

  const alreadyFiled = await QuestionBank.find({ sourceExamQid: { $in: questions.map(q => q._id) } })
    .select('sourceExamQid');
  const filed = new Set(alreadyFiled.map(q => String(q.sourceExamQid)));
  const fresh = questions.filter(q => !filed.has(String(q._id)));
  if (fresh.length === 0) return { archived: 0, skipped: questions.length };

  const now = new Date();
  const docs = fresh.map(q => ({
    schoolId: exam.schoolId,
    subjectId: exam.subjectId || null,
    gradeLevel: exam.gradeLevel,
    academicYear: exam.academicYear || '',
    semester: Number(exam.semester) === 2 ? 2 : 1,
    questionText: q.questionText,
    questionType: q.questionType,
    options: q.options || [],
    correctAnswer: q.correctAnswer,
    points: Number(q.points) > 0 ? Number(q.points) : 1,
    declaredDifficulty: KNOWN_DIFFICULTY.includes(q.difficultyBand) ? q.difficultyBand : 'medium',
    tags: ['from-exam'],
    timesUsed: 0,
    lastUsedAt: null,
    // Filed shared: the whole point of archiving after an exam is that the next
    // school does not have to write these questions themselves.
    shared: true,
    sharedAt: now,
    sharedBy: 'exam-archive',
    sourceExamId: exam._id,
    sourceExamQid: q._id,
    sourceExamTitle: exam.title || '',
    createdBy: exam.createdBy || null
  }));

  try {
    await QuestionBank.insertMany(docs, { ordered: false });
  } catch (err) {
    // 11000 = a concurrent close of the same exam raced us to some rows.
    // Everything already written stays; nothing else needs doing.
    if (err && err.code === 11000) return { archived: 0, skipped: questions.length };
    throw err;
  }
  return { archived: docs.length, skipped: questions.length - docs.length };
}

// Never lets an archiving failure break the close itself — an exam that ends
// must end even if the bank write goes wrong.
async function archiveExamToBankSafe(examOrId) {
  try {
    return await archiveExamToBank(examOrId);
  } catch (err) {
    console.error('[examArchive] failed to file exam', err);
    return { archived: 0, skipped: 0, error: true };
  }
}

module.exports = { archiveExamToBank, archiveExamToBankSafe };
