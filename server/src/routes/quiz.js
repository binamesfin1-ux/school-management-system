const express = require('express');
const router = express.Router();
const { PracticeQuiz, PracticeQuizAssignment, PracticeQuizAttempt, Subject, Student } = require('../models');
const { requireStudent } = require('../middleware/auth');
const { requirePremium } = require('../services/premium');
const { generatePracticeQuiz, aiHealthCheck, activeProvider, getUserPreferredModel, publicHealthMessage } = require('../services/ai');
const { isStaleGeneration, STALE_MESSAGE } = require('../services/staleJobs');
const rateLimit = require('../middleware/rateLimit');

// Self-test quiz: the student asks BnexusAI for a quiz on a topic they choose,
// takes it, and gets graded feedback. Nothing here is official — no Mark is
// written and no ExamSession is created, so a practice quiz can never change a
// real result.

// Generation costs a model call, so cap it per IP. Separate scope from the login
// budget so practice sessions and sign-ins never eat each other's quota.
const quizGenerationLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  scope: 'quiz.generate',
  message: 'You are generating quizzes too quickly. Please wait a few minutes and try again.'
});

const DIFFICULTIES = ['easy', 'medium', 'hard'];
const MIN_QUESTIONS = 3;
const MAX_QUESTIONS = 20;
const MAX_TOPIC_LENGTH = 120;
const MAX_INSTRUCTIONS = 500;
const QUESTION_TYPES = ['mcq', 'true_false', 'mixed'];
const MAX_TIME_LIMIT_SECONDS = 2 * 60 * 60;
const SUBMIT_GRACE_MS = 30 * 1000;

function normalizeQuestionTypes(input) {
  if (!Array.isArray(input)) return ['mcq'];
  const picked = [...new Set(input.filter(t => QUESTION_TYPES.includes(t)))];
  return picked.length ? picked : ['mcq'];
}

// Draft rows are deliberately sparse: only answered questions are stored, so a
// cleared answer removes its row instead of looking like an explicit "wrong".
function sanitizeDraftAnswers(quiz, input) {
  if (!Array.isArray(input)) return [];
  const valid = new Map(
    (quiz.questions || []).map(q => [
      String(q._id),
      Math.max(0, (q.options || []).length - 1)
    ])
  );
  const out = [];
  const seen = new Set();
  for (const row of input.slice(0, 100)) {
    const questionId = typeof row?.questionId === 'string' ? row.questionId : '';
    if (!valid.has(questionId) || seen.has(questionId)) continue;
    const selectedIndex = row?.selectedIndex;
    if (!Number.isInteger(selectedIndex) || selectedIndex < 0 || selectedIndex > valid.get(questionId)) continue;
    seen.add(questionId);
    out.push({ questionId, selectedIndex });
  }
  return out;
}

function sanitizeMarked(quiz, input) {
  if (!Array.isArray(input)) return [];
  const valid = new Set((quiz.questions || []).map(q => String(q._id)));
  return [...new Set(input.filter(id => typeof id === 'string' && valid.has(id)))].slice(0, 100);
}

function isExpired(quiz) {
  if (!quiz.timeLimitSeconds || !quiz.startedAt) return false;
  return Date.now() > new Date(quiz.startedAt).getTime() + quiz.timeLimitSeconds * 1000;
}

function remainingSeconds(quiz) {
  if (!quiz.timeLimitSeconds || !quiz.startedAt) return null;
  return Math.max(0, Math.ceil(
    (new Date(quiz.startedAt).getTime() + quiz.timeLimitSeconds * 1000 - Date.now()) / 1000
  ));
}

function gradeAnswers(quiz, submitted) {
  const answers = [];
  let score = 0;
  let totalPoints = 0;
  for (const q of quiz.questions) {
    const points = q.points || 1;
    totalPoints += points;
    const entry = (Array.isArray(submitted) ? submitted : [])
      .find(a => a?.questionId === String(q._id));
    // An out-of-range or missing index counts as wrong rather than erroring:
    // the student gets a result for what they actually answered.
    const selectedIndex = Number.isInteger(entry?.selectedIndex)
      && entry.selectedIndex >= 0 && entry.selectedIndex < q.options.length
      ? entry.selectedIndex
      : null;
    const isCorrect = selectedIndex !== null && selectedIndex === q.correctIndex;
    if (isCorrect) score += points;
    answers.push({ questionId: String(q._id), selectedIndex, isCorrect });
  }
  return {
    answers,
    score,
    totalPoints,
    percentage: totalPoints ? Math.round((score / totalPoints) * 100) : 0
  };
}

async function finalizeQuiz(quiz, submitted) {
  const graded = gradeAnswers(quiz, submitted);
  quiz.answers = graded.answers;
  quiz.draftAnswers = [];
  quiz.markedQuestionIds = [];
  quiz.score = graded.score;
  quiz.totalPoints = graded.totalPoints;
  quiz.percentage = graded.percentage;
  quiz.status = 'completed';
  quiz.completedAt = new Date();
  quiz.lastSavedAt = quiz.completedAt;
  if (quiz.startedAt) {
    quiz.timeSpentSeconds = Math.max(0, Math.round(
      (quiz.completedAt.getTime() - new Date(quiz.startedAt).getTime()) / 1000
    ));
  }
  await quiz.save();
  return graded;
}

// A browser that closes mid-quiz never submits. The next request touching the
// quiz finalizes it from the last autosave, so a timed quiz cannot stay "open"
// indefinitely just because nobody called submit.
async function finalizeIfExpired(quiz) {
  if (quiz.status !== 'ready' || !isExpired(quiz)) return false;
  await finalizeQuiz(quiz, quiz.draftAnswers || []);
  return true;
}

// A quiz still "generating" well past the model timeout is a dead background job
// (process restart / crash). Mark it failed so the client stops polling forever
// and offers a retry. Mutates the passed-in docs so the response is consistent.
async function failStaleGenerating(quizzes) {
  const stale = quizzes.filter(q => q.status === 'generating' && isStaleGeneration(q.createdAt));
  if (!stale.length) return;
  await PracticeQuiz.updateMany(
    { _id: { $in: stale.map(q => q._id) }, status: 'generating' },
    { status: 'failed', error: STALE_MESSAGE }
  );
  stale.forEach(q => { q.status = 'failed'; q.error = STALE_MESSAGE; });
}

// The list the student picks a subject from. Curriculum only — if the school has
// not set up subjects the student still gets a free-text box, because the topic
// they care about is what matters and must not be blocked by missing setup.
router.get('/subjects', requireStudent, async (req, res) => {
  try {
    const student = await Student.findOne({
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    }).select('grade').lean();
    // Prefer the subjects configured for this student's grade. A school that has
    // not attached subjects to grades yet still gets the full list so practice
    // never becomes impossible because of missing setup.
    let subjects = [];
    if (student?.grade) {
      subjects = await Subject.find({ schoolId: req.session.school_id, gradeLevel: student.grade })
        .select('name gradeLevel')
        .sort({ name: 1 });
    }
    if (!subjects.length) {
      subjects = await Subject.find({ schoolId: req.session.school_id })
        .select('name gradeLevel')
        .sort({ name: 1 });
    }
    res.json({ subjects, aiProvider: activeProvider() });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Tells the client whether an AI provider is reachable, so the UI can warn
// before the student spends time filling in the form for nothing.
router.get('/status', requireStudent, async (req, res) => {
  // Check the model this student actually picked, not just the server default,
  // so the badge cannot say "Connected" while generation would be refused.
  const preferred = await getUserPreferredModel(req.session);
  const health = await aiHealthCheck(preferred || undefined);
  res.json({
    online: health.online,
    hasModel: health.hasModel,
    provider: health.provider,
    model: health.model,
    message: publicHealthMessage(health)
  });
});

// Starts generation and returns immediately. The quiz is persisted first so the
// work survives a refresh, a navigation, or the student closing the tab —
// generation continues in the background and the client polls GET /quiz/:id.
router.post('/generate', requireStudent, requirePremium, quizGenerationLimiter, async (req, res) => {
  const { school_id, student_id } = req.session;
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
  const difficulty = DIFFICULTIES.includes(req.body?.difficulty) ? req.body.difficulty : 'medium';
  const requested = parseInt(req.body?.count, 10);
  const instructions = typeof req.body?.instructions === 'string' ? req.body.instructions.trim() : '';
  const questionTypes = normalizeQuestionTypes(req.body?.questionTypes);
  const rawTimeLimit = parseInt(req.body?.timeLimitSeconds, 10);
  const timeLimitSeconds = Number.isInteger(rawTimeLimit) && rawTimeLimit >= 60 && rawTimeLimit <= MAX_TIME_LIMIT_SECONDS
    ? rawTimeLimit
    : 0;
  const randomizeQuestions = req.body?.randomizeQuestions === true;
  const randomizeOptions = req.body?.randomizeOptions === true;

  if (!subject) return res.status(400).json({ error: 'Please choose a subject.' });
  if (!topic) return res.status(400).json({ error: 'Please enter the topic you want to be quizzed on.' });
  if (topic.length > MAX_TOPIC_LENGTH) {
    return res.status(400).json({ error: `Topic must be ${MAX_TOPIC_LENGTH} characters or fewer.` });
  }
  if (instructions.length > MAX_INSTRUCTIONS) {
    return res.status(400).json({ error: `Additional instructions must be ${MAX_INSTRUCTIONS} characters or fewer.` });
  }
  if (!Number.isInteger(requested) || requested < MIN_QUESTIONS || requested > MAX_QUESTIONS) {
    return res.status(400).json({ error: `Number of questions must be between ${MIN_QUESTIONS} and ${MAX_QUESTIONS}.` });
  }

  // Refuse early rather than creating a row that can only fail. Saves the
  // student a wait and avoids leaving 'failed' quizzes in their history.
  const preferredModel = (await getUserPreferredModel(req.session)) || undefined;
  const model = typeof req.body?.model === 'string' && req.body.model.trim()
    ? req.body.model.trim()
    : preferredModel;
  const health = await aiHealthCheck(model);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({
      error: publicHealthMessage(health),
      aiOffline: true
    });
  }

  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id })
      .select('grade');
    const quiz = await PracticeQuiz.create({
      schoolId: school_id,
      studentId: student_id,
      subject,
      topic,
      difficulty,
      questionCount: requested,
      instructions,
      questionTypes,
      timeLimitSeconds,
      randomizeQuestions,
      randomizeOptions,
      provider: health.provider || activeProvider(),
      model: model || null,
      status: 'generating'
    });

    // fire-and-forget: the response returns now, generation continues regardless
    (async () => {
      try {
        const questions = await generatePracticeQuiz({
          subject,
          topic,
          difficulty,
          count: requested,
          gradeLevel: student?.grade ? `Grade ${student.grade}` : '',
          model,
          instructions,
          questionTypes,
          randomizeQuestions,
          randomizeOptions
        });
        if (!questions.length) {
          throw new Error('BnexusAI could not produce a usable quiz for that topic. Try a broader topic.');
        }
        // The model may return fewer than asked. Record what actually arrived so
        // the UI can tell the student instead of implying a full-length quiz.
        await PracticeQuiz.updateOne(
          { _id: quiz._id, schoolId: school_id, studentId: student_id },
          { questions, totalPoints: questions.reduce((sum, q) => sum + (q.points || 1), 0), status: 'ready' }
        );
      } catch (e) {
        // Keep the actionable "try a broader topic" case, but never persist a
        // provider error that names environment variables or install commands.
        const message = /usable quiz/i.test(e?.message || '')
          ? e.message
          : 'BnexusAI could not finish this quiz. Please try again or choose another topic.';
        await PracticeQuiz.updateOne(
          { _id: quiz._id, schoolId: school_id, studentId: student_id },
          { status: 'failed', error: message }
        );
      }
    })();

    res.json({ quizId: String(quiz._id), status: 'generating' });
  } catch (err) {
    console.error('[quiz.js] generate start error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const quizzes = await PracticeQuiz.find({ schoolId: school_id, studentId: student_id })
      .sort({ createdAt: -1 })
      .limit(50);
    await failStaleGenerating(quizzes);
    // Summaries only — a list of 50 quizzes must not carry 50 sets of answers.
    res.json({
      quizzes: quizzes.map(q => ({
        _id: q._id,
        subject: q.subject,
        topic: q.topic,
        difficulty: q.difficulty,
        instructions: q.instructions,
        questionTypes: q.questionTypes,
        timeLimitSeconds: q.timeLimitSeconds,
        questionCount: q.questions.length || q.questionCount,
        requestedCount: q.questionCount,
        status: q.status,
        percentage: q.percentage,
        score: q.score,
        totalPoints: q.totalPoints,
        timeSpentSeconds: q.timeSpentSeconds,
        hasDraft: (q.draftAnswers || []).length > 0,
        createdAt: q.createdAt,
        startedAt: q.startedAt,
        completedAt: q.completedAt
      }))
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---- Teacher-assigned practice quizzes (student side) ----------------------

// The quizzes a teacher has published to this student's grade (and section).
// Each row carries the student's attempt summary, if any, so the list can show
// "Completed — 80%" without a second request.
router.get('/assigned', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id }).select('grade section');
    if (!student) return res.status(404).json({ error: 'Student not found.' });

    const quizzes = await PracticeQuizAssignment.find({
      schoolId: school_id,
      status: 'published',
      gradeLevel: student.grade,
      $or: [{ section: '' }, { section: student.section }]
    }).select('title subject topic difficulty dueAt publishedAt questions').sort({ publishedAt: -1 });

    const attempts = await PracticeQuizAttempt.find({
      schoolId: school_id, studentId: student_id, assignmentId: { $in: quizzes.map(q => q._id) }
    });
    const byAssignment = {};
    attempts.forEach(a => { byAssignment[String(a.assignmentId)] = a; });

    res.json({
      quizzes: quizzes.map(q => {
        const a = byAssignment[String(q._id)];
        const status = a ? (a.status || 'completed') : null;
        const completed = status === 'completed';
        return {
          _id: q._id, title: q.title, subject: q.subject, topic: q.topic, difficulty: q.difficulty,
          dueAt: q.dueAt, publishedAt: q.publishedAt, questionCount: q.questions.length,
          attempt: a ? {
            status,
            score: completed ? a.score : null,
            totalPoints: completed ? a.totalPoints : null,
            percentage: completed ? a.percentage : null,
            completedAt: a.completedAt,
            startedAt: a.startedAt,
            answeredCount: (a.draftAnswers || a.answers || []).length
          } : null
        };
      })
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// One assignment. If the student has already completed it, the correct answers
// and explanations come back for review; otherwise they are stripped, exactly as
// the self-test route does.
router.get('/assigned/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id }).select('grade section');
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const quiz = await PracticeQuizAssignment.findOne({
      _id: req.params.id, schoolId: school_id, status: 'published',
      gradeLevel: student.grade, $or: [{ section: '' }, { section: student.section }]
    });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });

    const attempt = await PracticeQuizAttempt.findOne({
      schoolId: school_id, studentId: student_id, assignmentId: quiz._id
    });
    const plain = quiz.toObject();
    const completed = attempt && (attempt.status || 'completed') === 'completed';
    if (!completed) {
      for (const q of plain.questions) { delete q.correctIndex; delete q.explanation; }
    }
    res.json({ quiz: plain, attempt: attempt ? attempt.toObject() : null });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Autosave an assigned attempt. The first save starts the attempt; later saves
// replace the draft. A completed attempt can never be reopened.
router.patch('/assigned/:id/draft', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id }).select('grade section');
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const quiz = await PracticeQuizAssignment.findOne({
      _id: req.params.id, schoolId: school_id, status: 'published',
      gradeLevel: student.grade, $or: [{ section: '' }, { section: student.section }]
    });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });

    let attempt = await PracticeQuizAttempt.findOne({
      schoolId: school_id, studentId: student_id, assignmentId: quiz._id
    });
    if (attempt && (attempt.status || 'completed') === 'completed') {
      return res.status(409).json({ error: 'You have already submitted this quiz.', attempt: attempt.toObject() });
    }
    if (!attempt) {
      try {
        attempt = await PracticeQuizAttempt.create({
          schoolId: school_id,
          assignmentId: quiz._id,
          studentId: student_id,
          status: 'in_progress',
          startedAt: new Date()
        });
      } catch (e) {
        // A double-tap can race the create; use the row the other request made.
        if (e && e.code === 11000) {
          attempt = await PracticeQuizAttempt.findOne({
            schoolId: school_id, studentId: student_id, assignmentId: quiz._id
          });
        } else {
          throw e;
        }
      }
    }
    if (!attempt || (attempt.status || 'completed') === 'completed') {
      return res.status(409).json({ error: 'This quiz is no longer open.' });
    }

    attempt.draftAnswers = sanitizeDraftAnswers(quiz, req.body?.answers);
    attempt.markedQuestionIds = sanitizeMarked(quiz, req.body?.markedQuestionIds);
    attempt.lastSavedAt = new Date();
    await attempt.save();
    res.json({
      savedAt: attempt.lastSavedAt,
      startedAt: attempt.startedAt,
      answeredCount: attempt.draftAnswers.length
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/assigned/:id/submit', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const student = await Student.findOne({ schoolId: school_id, studentId: student_id }).select('grade section');
    if (!student) return res.status(404).json({ error: 'Student not found.' });
    const quiz = await PracticeQuizAssignment.findOne({
      _id: req.params.id, schoolId: school_id, status: 'published',
      gradeLevel: student.grade, $or: [{ section: '' }, { section: student.section }]
    });
    if (!quiz) return res.status(404).json({ error: 'Practice quiz not found.' });
    if (!quiz.questions.length) return res.status(409).json({ error: 'This quiz has no questions.' });

    const existing = await PracticeQuizAttempt.findOne({
      schoolId: school_id, studentId: student_id, assignmentId: quiz._id
    });
    if (existing && (existing.status || 'completed') === 'completed') {
      return res.status(409).json({ error: 'You have already submitted this quiz.', attempt: existing.toObject() });
    }

    const submitted = Array.isArray(req.body?.answers) ? req.body.answers : [];
    const graded = gradeAnswers(quiz, submitted);

    let attempt;
    const completedAt = new Date();
    const update = {
      answers: graded.answers,
      draftAnswers: [],
      markedQuestionIds: [],
      score: graded.score,
      totalPoints: graded.totalPoints,
      percentage: graded.percentage,
      status: 'completed',
      lastSavedAt: completedAt,
      completedAt,
      timeSpentSeconds: existing?.startedAt
        ? Math.max(0, Math.round((completedAt.getTime() - new Date(existing.startedAt).getTime()) / 1000))
        : 0
    };
    try {
      if (existing) {
        attempt = await PracticeQuizAttempt.findOneAndUpdate(
          {
            _id: existing._id,
            schoolId: school_id,
            studentId: student_id,
            status: { $ne: 'completed' }
          },
          { $set: update },
          { returnDocument: 'after' }
        );
      } else {
        attempt = await PracticeQuizAttempt.create({
          schoolId: school_id,
          assignmentId: quiz._id,
          studentId: student_id,
          startedAt: completedAt,
          ...update
        });
      }
    } catch (e) {
      // The unique index is the real guard against a double submit racing the
      // check above; report it the same way.
      if (e && e.code === 11000) {
        return res.status(409).json({ error: 'You have already submitted this quiz.' });
      }
      throw e;
    }
    if (!attempt) {
      return res.status(409).json({ error: 'You have already submitted this quiz.' });
    }

    res.json({ attempt: attempt.toObject(), quiz: quiz.toObject(), correct: graded.answers.filter(a => a.isCorrect).length });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Strips the answers before the quiz has been submitted. Without this the client
// could read correctIndex out of the response and answer perfectly every time,
// which makes the self-test worthless.
function redact(quiz) {
  const plain = quiz.toObject();
  // `questionCount` stores how many the student asked for; expose the number
  // actually generated so a short model response is visible, not silently
  // presented as a full quiz.
  plain.requestedCount = quiz.questionCount;
  plain.questionCount = (quiz.questions || []).length || quiz.questionCount;
  if (plain.status === 'completed') return plain;
  for (const q of plain.questions || []) {
    delete q.correctIndex;
    delete q.explanation;
  }
  return plain;
}

// Autosave answers while a self-test is open. The first save starts the clock;
// the quiz stays 'ready' until submission (or a timed auto-submit).
router.patch('/:id/draft', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const quiz = await PracticeQuiz.findOne({
      _id: req.params.id, schoolId: school_id, studentId: student_id
    });
    if (!quiz) return res.status(404).json({ error: 'Quiz not found.' });
    if (quiz.status === 'generating' || quiz.status === 'failed') {
      return res.status(409).json({ error: 'This quiz is not ready to answer.' });
    }
    if (quiz.status === 'completed') {
      return res.status(409).json({ error: 'This quiz has already been submitted.' });
    }
    if (await finalizeIfExpired(quiz)) {
      return res.json({ completed: true, quiz: quiz.toObject() });
    }

    if (!quiz.startedAt) quiz.startedAt = new Date();
    quiz.draftAnswers = sanitizeDraftAnswers(quiz, req.body?.answers);
    quiz.markedQuestionIds = sanitizeMarked(quiz, req.body?.markedQuestionIds);
    quiz.lastSavedAt = new Date();
    await quiz.save();
    res.json({
      savedAt: quiz.lastSavedAt,
      startedAt: quiz.startedAt,
      answeredCount: quiz.draftAnswers.length,
      remainingSeconds: remainingSeconds(quiz)
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const quiz = await PracticeQuiz.findOne({
      _id: req.params.id, schoolId: school_id, studentId: student_id
    });
    if (!quiz) return res.status(404).json({ error: 'Quiz not found.' });
    if (quiz.status === 'generating' && isStaleGeneration(quiz.createdAt)) {
      await PracticeQuiz.updateOne(
        { _id: quiz._id, schoolId: school_id, studentId: student_id, status: 'generating' },
        { status: 'failed', error: STALE_MESSAGE }
      );
      quiz.status = 'failed';
      quiz.error = STALE_MESSAGE;
    }
    await finalizeIfExpired(quiz);
    res.json({ quiz: redact(quiz) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Grades the attempt. Grading happens here rather than in the browser so the
// stored result always matches the stored questions, and so a client cannot post
// its own score.
router.post('/:id/submit', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const quiz = await PracticeQuiz.findOne({
      _id: req.params.id, schoolId: school_id, studentId: student_id
    });
    if (!quiz) return res.status(404).json({ error: 'Quiz not found.' });
    if (quiz.status === 'generating') return res.status(409).json({ error: 'This quiz is still being generated.' });
    if (quiz.status === 'failed') return res.status(409).json({ error: 'This quiz failed to generate.' });
    if (!quiz.questions.length) return res.status(409).json({ error: 'This quiz has no questions.' });
    if (quiz.status === 'completed') {
      return res.status(409).json({ error: 'This quiz has already been submitted.', quiz });
    }

    const submitted = Array.isArray(req.body?.answers) ? req.body.answers : [];
    // A request that arrives more than 30s after the deadline is graded from the
    // last autosave instead of trusting a browser that kept the quiz open. The
    // small grace absorbs network latency for a submission made at zero.
    const deadline = quiz.startedAt && quiz.timeLimitSeconds
      ? new Date(quiz.startedAt).getTime() + quiz.timeLimitSeconds * 1000
      : null;
    const late = deadline !== null && Date.now() > deadline + SUBMIT_GRACE_MS;
    const source = late ? (quiz.draftAnswers || []) : submitted;
    const graded = await finalizeQuiz(quiz, source);

    // Only now is it safe to hand back the correct answers, for the review screen.
    res.json({
      quiz: quiz.toObject(),
      correct: graded.answers.filter(a => a.isCorrect).length,
      timeExpired: late
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const r = await PracticeQuiz.deleteOne({
      _id: req.params.id, schoolId: school_id, studentId: student_id
    });
    if (!r.deletedCount) return res.status(404).json({ error: 'Quiz not found.' });
    res.json({ ok: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
