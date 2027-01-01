const express = require('express');
const router = express.Router();
const { requireStudent } = require('../middleware/auth');
const rateLimit = require('../middleware/rateLimit');
const {
  queryOllama,
  extractJson,
  ollamaHealthCheck,
  publicHealthMessage,
  getUserPreferredModel,
  summarizeText,
  translateText,
  activeProvider,
  MATH_FORMAT_RULE
} = require('../services/ai');
const { Subject, ExamSchedule, StudyItem } = require('../models');

// The BnexusAI Learning Studio is a student-only workspace. Every route resolves
// the acting student from the signed-in session (req.student), never from the
// request body, so one student can never read another's context or saved items.
const studioLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 30,
  scope: 'ai.studio',
  message: 'You are using the Learning Studio tools too quickly. Please wait a few minutes and try again.'
});

const clean = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function resolveModel(req) {
  return clean(req.body?.model) || (await getUserPreferredModel(req.session)) || undefined;
}

async function requireModel(req, res) {
  const model = await resolveModel(req);
  const health = await ollamaHealthCheck(model);
  if (!health.online || !health.hasModel) {
    res.status(503).json({
      error: publicHealthMessage(health),
      aiOffline: true
    });
    return null;
  }
  return model;
}

// ---------------------------------------------------------------------------
// Context: everything the Studio needs to personalise itself, all of it read
// from real EduOS data and scoped to the signed-in student's grade/stream.
// ---------------------------------------------------------------------------
router.get('/context', requireStudent, async (req, res) => {
  try {
    const student = req.student;
    const subjectQuery = { schoolId: req.session.school_id, gradeLevel: student.grade };
    if (student.grade > 10 && student.stream) subjectQuery.stream = student.stream;

    const [subjects, upcoming] = await Promise.all([
      Subject.find(subjectQuery).select('name gradeLevel isEes').sort({ name: 1 }).lean(),
      ExamSchedule.find({ schoolId: req.session.school_id, gradeLevel: student.grade, date: { $gte: new Date() } })
        .sort({ date: 1, startTime: 1 })
        .limit(8)
        .lean()
    ]);

    res.json({
      student: {
        name: `${student.firstName} ${student.lastName}`.trim(),
        studentId: student.studentId,
        grade: student.grade,
        section: student.section || '',
        stream: student.stream || ''
      },
      subjects: subjects.map(s => ({ name: s.name, isEes: !!s.isEes })),
      upcomingExams: upcoming.map(e => ({
        _id: e._id,
        title: e.title,
        subject: e.subject || '',
        date: e.date,
        startTime: e.startTime || '',
        portionStart: e.portionStart || '',
        portionEnd: e.portionEnd || ''
      }))
    });
  } catch (err) {
    console.error('[learningStudio]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Learning tools. Each uses the configured BnexusAI provider (Ollama/OpenAI)
// through the shared query helpers, so there is no second AI system, and each
// checks real model health before promising anything.
// ---------------------------------------------------------------------------
function flashcardsPrompt({ subject, grade, topic, difficulty, count }) {
  return `You are BnexusAI, a study assistant in the EduOS platform.
Create ${count} revision flashcards for a student.
Subject: ${subject}${grade ? `\nGrade level: ${grade}` : ''}
Topic: ${topic || subject}
Difficulty: ${difficulty || 'medium'}
Each flashcard has a concise question or term on the front and a clear answer or explanation on the back.
${MATH_FORMAT_RULE}
Respond with ONLY a JSON array, no prose and no markdown fence:
[{"front":"...","back":"..."}]`;
}

function examPlanPrompt({ subject, grade, topics, difficult, examDate, minutes }) {
  return `You are BnexusAI, an exam-preparation coach in the EduOS platform.
Build a practical, realistic revision plan.
Subject: ${subject}${grade ? `\nGrade level: ${grade}` : ''}
Topics to revise: ${topics || subject}
Areas the student finds difficult: ${difficult || 'mixed'}
${examDate ? `Exam date: ${examDate}` : 'No exam date given.'}
Available study time: ${minutes ? `${minutes} minutes total` : 'a few hours across the week'}
${MATH_FORMAT_RULE}
Respond with ONLY valid JSON, no prose and no markdown fence:
{"title":"...","days":[{"label":"Day 1 - ...","focus":"...","tasks":["..."]}],"tips":["..."]}
Use at most 7 days. Be specific and encouraging. Do not promise guaranteed results.`;
}

function studySessionPrompt({ subject, grade, topic, objective, minutes }) {
  return `You are BnexusAI, a study coach in the EduOS platform.
Guide one focused study session.
Subject: ${subject}${grade ? `\nGrade level: ${grade}` : ''}
Topic: ${topic || subject}
Objective: ${objective || 'understand the topic well'}
Time available: ${minutes || 30} minutes
${MATH_FORMAT_RULE}
Respond with ONLY valid JSON, no prose and no markdown fence:
{"objective":"...","outline":["..."],"checkpoints":[{"question":"...","hint":"..."}],"nextSteps":["..."]}
Give 3 to 5 outline points and 2 to 4 checkpoints.`;
}

function explainMistakePrompt({ subject, grade, question, attempt, expected }) {
  return `You are BnexusAI, a kind and patient tutor in the EduOS platform. Never shame the student; mistakes are how we learn.
Subject: ${subject}${grade ? `\nGrade level: ${grade}` : ''}
Original question: ${question}
Student's attempt: ${attempt}
${expected ? `Expected answer: ${expected}` : ''}
${MATH_FORMAT_RULE}
Write a short analysis in markdown with these headings:
### Where the confusion likely is
### The concept to revisit
### A corrected approach (step by step)
### One similar practice question (do not reveal its answer)
Keep the whole reply under 300 words.`;
}

const TOOLS = {
  flashcards: {
    build: (b) => flashcardsPrompt({
      subject: b.subject, grade: b.grade, topic: b.topic, difficulty: b.difficulty,
      count: Math.min(Math.max(parseInt(b.count, 10) || 8, 4), 20)
    }),
    numPredict: 1400,
    shape: (parsed) => {
      const cards = Array.isArray(parsed)
        ? parsed.map(c => ({ front: clean(c?.front, 400), back: clean(c?.back, 800) }))
          .filter(c => c.front && c.back)
        : [];
      return cards.length ? { cards } : null;
    }
  },
  exam_plan: {
    build: (b) => examPlanPrompt({
      subject: b.subject, grade: b.grade, topics: b.topics, difficult: b.difficult,
      examDate: b.examDate, minutes: b.minutes
    }),
    numPredict: 1200,
    shape: (parsed) => {
      if (!parsed || typeof parsed !== 'object') return null;
      const days = (Array.isArray(parsed.days) ? parsed.days : [])
        .slice(0, 7)
        .map(d => ({
          label: clean(d?.label, 120),
          focus: clean(d?.focus, 200),
          tasks: (Array.isArray(d?.tasks) ? d.tasks : []).map(t => clean(t, 240)).filter(Boolean)
        }))
        .filter(d => d.label || d.focus || d.tasks.length);
      const tips = (Array.isArray(parsed.tips) ? parsed.tips : []).map(t => clean(t, 240)).filter(Boolean);
      if (!days.length && !tips.length) return null;
      return { title: clean(parsed.title, 160) || 'Revision plan', days, tips };
    }
  },
  study_session: {
    build: (b) => studySessionPrompt({
      subject: b.subject, grade: b.grade, topic: b.topic, objective: b.objective, minutes: b.minutes
    }),
    numPredict: 900,
    shape: (parsed) => {
      if (!parsed || typeof parsed !== 'object') return null;
      const outline = (Array.isArray(parsed.outline) ? parsed.outline : []).map(o => clean(o, 240)).filter(Boolean);
      const checkpoints = (Array.isArray(parsed.checkpoints) ? parsed.checkpoints : [])
        .map(c => ({ question: clean(c?.question, 300), hint: clean(c?.hint, 300) }))
        .filter(c => c.question);
      const nextSteps = (Array.isArray(parsed.nextSteps) ? parsed.nextSteps : []).map(n => clean(n, 240)).filter(Boolean);
      if (!outline.length && !checkpoints.length) return null;
      return { objective: clean(parsed.objective, 240), outline, checkpoints, nextSteps };
    }
  },
  explain_mistake: {
    build: (b) => explainMistakePrompt({
      subject: b.subject, grade: b.grade, question: b.question, attempt: b.attempt, expected: b.expected
    }),
    numPredict: 700,
    text: true,
    shape: (raw) => (raw && raw.trim() ? { text: raw.trim() } : null)
  },
  summarize: {
    // Delegates to the existing /ai/summarize logic so summarising behaves
    // identically here and everywhere else.
    direct: async ({ text, style, model }) => {
      const reply = await summarizeText({ text, style, model });
      return reply ? { text: reply } : null;
    }
  },
  translate: {
    // Same translation engine as the rest of the platform, exposed in the
    // student's own workspace where translation belongs.
    direct: async ({ text, targetLang, model }) => {
      const reply = await translateText(text, targetLang, model);
      return reply ? { text: reply } : null;
    }
  }
};

router.post('/tools/:tool', requireStudent, studioLimiter, async (req, res) => {
  const tool = String(req.params.tool || '');
  const spec = TOOLS[tool];
  if (!spec) return res.status(400).json({ error: 'Unknown learning tool.' });

  const b = req.body || {};
  try {
    const model = await requireModel(req, res);
    if (model === null) return undefined;

    if (spec.direct) {
      const text = clean(b.text, 4000);
      if (!text) {
        return res.status(400).json({ error: tool === 'translate' ? 'Please add the text you want translated.' : 'Please add the text you want summarised.' });
      }
      const result = await spec.direct({ text, style: b.style, targetLang: b.targetLang, model });
      if (!result) return res.status(503).json({ error: 'BnexusAI could not answer right now. Please try again.' });
      return res.json({ tool, result, provider: activeProvider() });
    }

    const subject = clean(b.subject, 80);
    if (!subject && tool !== 'summarize' && tool !== 'translate') {
      return res.status(400).json({ error: 'Please choose a subject first.' });
    }
    if (tool === 'explain_mistake') {
      if (!clean(b.question, 1000) || !clean(b.attempt, 1000)) {
        return res.status(400).json({ error: 'Please add both the question and your attempt.' });
      }
    }

    const raw = await queryOllama(spec.build(b), model, { numPredict: spec.numPredict, timeout: 120000 });
    if (!raw) return res.status(503).json({ error: 'BnexusAI could not answer right now. Please try again.' });

    const parsed = spec.text ? null : extractJson(raw);
    const result = spec.shape(spec.text ? raw : parsed);
    if (!result) {
      // Honest fallback: the tool could not be structured, so hand back what the
      // model actually said rather than inventing a result.
      return res.json({ tool, result: null, raw: raw.trim().slice(0, 4000), provider: activeProvider() });
    }
    res.json({ tool, result, provider: activeProvider() });
  } catch (err) {
    console.error('[learningStudio]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Saved learning library: the student's own saved explanations, summaries,
// flashcard sets and plans. Private to its owner.
// ---------------------------------------------------------------------------
router.get('/saved', requireStudent, async (req, res) => {
  try {
    const items = await StudyItem
      .find({ schoolId: req.session.school_id, studentId: req.session.student_id })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();
    res.json({ items });
  } catch (err) {
    console.error('[learningStudio]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/saved', requireStudent, async (req, res) => {
  try {
    const b = req.body || {};
    const title = clean(b.title, 200);
    if (!title) return res.status(400).json({ error: 'Give this item a title before saving.' });
    const kind = ['explanation', 'summary', 'flashcards', 'quiz', 'plan', 'note', 'translation'].includes(b.kind) ? b.kind : 'note';
    const item = await StudyItem.create({
      schoolId: req.session.school_id,
      studentId: req.session.student_id,
      kind,
      title,
      subject: clean(b.subject, 80),
      topic: clean(b.topic, 160),
      body: typeof b.body === 'string' ? b.body.slice(0, 20000) : '',
      payload: b.payload && typeof b.payload === 'object' ? b.payload : null
    });
    res.status(201).json({ item: item.toObject() });
  } catch (err) {
    console.error('[learningStudio]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/saved/:id', requireStudent, async (req, res) => {
  try {
    const r = await StudyItem.deleteOne({
      _id: req.params.id,
      schoolId: req.session.school_id,
      studentId: req.session.student_id
    });
    if (!r.deletedCount) return res.status(404).json({ error: 'Saved item not found.' });
    res.json({ ok: true });
  } catch (err) {
    console.error('[learningStudio]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
