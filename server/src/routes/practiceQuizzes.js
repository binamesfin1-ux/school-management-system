const express = require('express');
const router = express.Router();
const { PracticeQuizAssignment, PracticeQuizAttempt, Student } = require('../models');
const { requireAdmin } = require('../middleware/auth');
const { generatePracticeQuiz, ollamaHealthCheck, publicHealthMessage, getUserPreferredModel } = require('../services/ai');
const { isStaleGeneration, STALE_MESSAGE } = require('../services/staleJobs');
const { logAudit } = require('../services/audit');

// Practice quizzes are authored by teachers and the academic coordinator. The
// director may review them and their results but not author, and the registrar
// has no academic duty — the same split the exam-question routes use.
function authorsOnly(req, res, next) {
  if (req.session.role === 'admin') {
    return res.status(403).json({ error: 'Directors can review practice quizzes but do not author them.' });
  }
  if (req.session.role === 'registrar') {
    return res.status(403).json({ error: 'The registrar does not author practice quizzes.' });
  }
  next();
}

// Reading academic records is not part of the registrar's desk, matching the
// exam and marks routes.
function readersOnly(req, res, next) {
  if (req.session.role === 'registrar') {
    return res.status(403).json({ error: 'The registrar does not have access to academic records.' });
  }
  next();
}

const DIFFICULTIES = ['easy', 'medium', 'hard'];

// Only accept questions the grader can actually use: a prompt, at least two
// non-empty options, and a correctIndex that points at one of them. Dropping the
// rest rather than erroring lets a hand-edited quiz save its good rows.
function sanitizeQuestions(input) {
  if (!Array.isArray(input)) return [];
  const out = [];
  for (const q of input) {
    const questionText = typeof q?.questionText === 'string' ? q.questionText.trim() : '';
    const options = Array.isArray(q?.options)
      ? q.options.map(o => String(o ?? '').trim()).filter(o => o.length > 0)
      : [];
    if (!questionText || options.length < 2) continue;
    const correctIndex = Number.isInteger(q?.correctIndex) && q.correctIndex >= 0 && q.correctIndex < options.length
      ? q.correctIndex
      : 0;
    out.push({
      questionText,
      options,
      correctIndex,
      explanation: typeof q?.explanation === 'string' ? q.explanation : '',
      points: Number(q?.points) || 1
    });
  }
  return out;
}

const SUMMARY_FIELDS = 'title subject topic difficulty gradeLevel section status dueAt createdAt publishedAt questions';

function summarize(q) {
  return {
    _id: q._id,
    title: q.title,
    subject: q.subject,
    topic: q.topic,
    difficulty: q.difficulty,
    gradeLevel: q.gradeLevel,
    section: q.section,
    status: q.status,
    dueAt: q.dueAt,
    createdAt: q.createdAt,
    publishedAt: q.publishedAt,
    questionCount: (q.questions || []).length
  };
}

// The list screen. Teachers see the whole school's quizzes so a shared bank is
// visible; attempts are only ever returned per assignment on demand.
router.get('/', requireAdmin, readersOnly, async (req, res) => {
  try {
    const quizzes = await PracticeQuizAssignment.find({ schoolId: req.session.school_id })
      .select(SUMMARY_FIELDS)
      .sort({ createdAt: -1 });
    res.json({ quizzes: quizzes.map(summarize) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/', requireAdmin, authorsOnly, async (req, res) => {
  try {
    const body = req.body || {};
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const subject = typeof body.subject === 'string' ? body.subject.trim() : '';
    if (!title) return res.status(400).json({ error: 'A title is required.' });
    if (!subject) return res.status(400).json({ error: 'Please choose a subject.' });
    const grade = Number(body.gradeLevel);
    if (!Number.isInteger(grade) || grade < 1 || grade > 12) {
      return res.status(400).json({ error: 'Please choose a grade between 1 and 12.' });
    }

    const quiz = await PracticeQuizAssignment.create({
      schoolId: req.session.school_id,
      createdBy: req.session.admin_id,
      title,
      subject,
      topic: typeof body.topic === 'string' ? body.topic.trim() : '',
      difficulty: DIFFICULTIES.includes(body.difficulty) ? body.difficulty : 'medium',
      gradeLevel: grade,
      section: typeof body.section === 'string' ? body.section.trim() : '',
      dueAt: body.dueAt ? new Date(body.dueAt) : null,
      questions: sanitizeQuestions(body.questions),
      status: 'draft'
    });
    res.status(201).json({ quiz: quiz.toObject() });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', requireAdmin, readersOnly, async (req, res) => {
  try {
    const quiz = await PracticeQuizAssignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });
    // Clear a generation abandoned by a previous process (restart/crash) so the
    // teacher is never permanently locked out by "already in progress".
    if (quiz.aiGenerating && quiz.aiGenerating.generating && isStaleGeneration(quiz.aiGenerating.startedAt)) {
      quiz.aiGenerating = { generating: false, error: STALE_MESSAGE };
      await quiz.save();
    }
    res.json({ quiz: quiz.toObject() });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/:id', requireAdmin, authorsOnly, async (req, res) => {
  try {
    const quiz = await PracticeQuizAssignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });

    const body = req.body || {};
    if (typeof body.title === 'string' && body.title.trim()) quiz.title = body.title.trim();
    if (typeof body.subject === 'string' && body.subject.trim()) quiz.subject = body.subject.trim();
    if (typeof body.topic === 'string') quiz.topic = body.topic.trim();
    if (DIFFICULTIES.includes(body.difficulty)) quiz.difficulty = body.difficulty;
    if (Number.isInteger(Number(body.gradeLevel)) && Number(body.gradeLevel) >= 1 && Number(body.gradeLevel) <= 12) {
      quiz.gradeLevel = Number(body.gradeLevel);
    }
    if (typeof body.section === 'string') quiz.section = body.section.trim();
    if (body.dueAt !== undefined) quiz.dueAt = body.dueAt ? new Date(body.dueAt) : null;
    if (Array.isArray(body.questions)) quiz.questions = sanitizeQuestions(body.questions);

    if (body.status !== undefined) {
      // A quiz with no questions cannot be published: there would be nothing for
      // a student to answer.
      if (body.status === 'published' && quiz.questions.length === 0) {
        return res.status(400).json({ error: 'Add at least one question before publishing.' });
      }
      if (['draft', 'published', 'closed'].includes(body.status)) {
        quiz.status = body.status;
        if (body.status === 'published' && !quiz.publishedAt) quiz.publishedAt = new Date();
      }
    }

    await quiz.save();
    res.json({ quiz: quiz.toObject() });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id', requireAdmin, authorsOnly, async (req, res) => {
  try {
    const r = await PracticeQuizAssignment.deleteOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!r.deletedCount) return res.status(404).json({ error: 'Practice quiz not found.' });
    await PracticeQuizAttempt.deleteMany({ assignmentId: req.params.id, schoolId: req.session.school_id });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// AI-authored questions. Pro plan only, and generated in the background so a
// long model call is not tied to the request — the client polls GET /:id.
router.post('/:id/generate', requireAdmin, authorsOnly, async (req, res) => {
  try {
    const quiz = await PracticeQuizAssignment.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });
    if (quiz.aiGenerating && quiz.aiGenerating.generating && !isStaleGeneration(quiz.aiGenerating.startedAt)) {
      return res.status(409).json({ error: 'Question generation is already in progress.' });
    }

    const preferredModel = (await getUserPreferredModel(req.session)) || undefined;
    const model = typeof req.body?.model === 'string' && req.body.model.trim()
      ? req.body.model.trim()
      : preferredModel;
    const health = await ollamaHealthCheck(model);
    if (!health.online || !health.hasModel) {
      return res.status(503).json({ error: publicHealthMessage(health) });
    }

    const count = Math.min(Math.max(parseInt(req.body?.count, 10) || 5, 3), 20);
    quiz.aiGenerating = { generating: true, startedAt: new Date(), count };
    await quiz.save();
    res.json({ started: true, quizId: String(quiz._id) });

    // Optional AI brief from the creation panel. The service trims and
    // normalizes these (unknown types fall back to multiple choice), so pass
    // them straight through instead of duplicating that policy here.
    const instructions = typeof req.body?.instructions === 'string'
      ? req.body.instructions.trim().slice(0, 500)
      : '';
    const questionTypes = Array.isArray(req.body?.questionTypes)
      ? req.body.questionTypes.filter((t) => typeof t === 'string')
      : ['mcq'];

    (async () => {
      try {
        const questions = await generatePracticeQuiz({
          subject: quiz.subject,
          topic: quiz.topic || quiz.subject,
          difficulty: quiz.difficulty,
          count,
          gradeLevel: quiz.gradeLevel ? `Grade ${quiz.gradeLevel}` : '',
          model,
          instructions,
          questionTypes
        });
        if (!questions.length) {
          quiz.aiGenerating = { generating: false, error: 'BnexusAI could not produce a usable quiz for that topic.' };
        } else {
          // Append to whatever is already there so a teacher can generate a first
          // batch and hand-write a second without losing either.
          quiz.questions = quiz.questions.concat(questions);
          quiz.aiGenerating = { generating: false, generated: questions.length, finishedAt: new Date() };
        }
        await quiz.save();
        await logAudit({
          schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
          action: 'ai_generate_practice_quiz', targetType: 'practice_quiz', targetId: String(quiz._id),
          details: { generated: questions.length }
        });
      } catch (e) {
        const message = /usable quiz/i.test(e?.message || '')
          ? e.message
          : 'BnexusAI could not finish the questions. Please try again.';
        quiz.aiGenerating = { generating: false, error: message };
        await quiz.save().catch(() => {});
      }
    })();
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Teacher results view: every attempt for one assignment, newest first.
router.get('/:id/attempts', requireAdmin, readersOnly, async (req, res) => {
  try {
    const quiz = await PracticeQuizAssignment.findOne({ _id: req.params.id, schoolId: req.session.school_id })
      .select('title gradeLevel section questions');
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });
    // Autosaved attempts are not results yet. Legacy rows have no status field,
    // so anything other than `in_progress` counts as completed.
    const attempts = await PracticeQuizAttempt.find({
      assignmentId: req.params.id,
      schoolId: req.session.school_id,
      status: { $ne: 'in_progress' }
    }).sort({ completedAt: -1 });
    const students = await Student
      .find({ schoolId: req.session.school_id, studentId: { $in: attempts.map(a => a.studentId) } })
      .select('studentId firstName lastName');
    const nameOf = {};
    students.forEach(s => { nameOf[s.studentId] = `${s.firstName} ${s.lastName}`; });
    res.json({
      quiz: { _id: quiz._id, title: quiz.title, gradeLevel: quiz.gradeLevel, section: quiz.section, questionCount: quiz.questions.length },
      attempts: attempts.map(a => ({
        studentId: a.studentId,
        name: nameOf[a.studentId] || a.studentId,
        score: a.score,
        totalPoints: a.totalPoints,
        percentage: a.percentage,
        completedAt: a.completedAt
      }))
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;