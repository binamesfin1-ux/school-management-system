const express = require('express');
const router = express.Router();
const { verifyToken, getToken, isAcademic, isDirector, isHomeroomTeacher, isSubjectTeacher } = require('../middleware/auth');
const {
  aiHealthCheck,
  publicHealthMessage,
  aiTutor,
  aiTutorStream,
  summarizeText,
  generateLessonPlan,
  gradeFeedback,
  generateInsights,
  translateText,
  activeProvider,
  getUserPreferredModel
} = require('../services/ai');
const rateLimit = require('../middleware/rateLimit');

// AI tools are free for every authenticated student and staff account. Local
// Ollama inference is slow, so generation endpoints are rate-limited per IP to
// stop one user from saturating the server: 20 calls per 10 minutes.
const aiLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  max: 20,
  scope: 'ai.tools',
  message: 'You are using the AI tools too quickly. Please wait a few minutes and try again.'
});

// Accepts a signed-in student OR staff account. Both portals are free to use,
// so there is no paid-access check — just a valid session.
function requireStudentOrStaff(req, res, next) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload || !['student', 'admin'].includes(payload.portal)) {
    return res.status(401).json({ error: 'Unauthorized. Sign in to use the AI tools.' });
  }
  req.session = payload;
  req.portal = payload.portal;
  next();
}

function requireStaff(req, res, next) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload) {
    return res.status(401).json({ error: 'Unauthorized. Staff login required.' });
  }
  if (payload.portal !== 'admin') {
    return res.status(403).json({ error: 'Forbidden. Staff access required.' });
  }
  req.session = payload;
  next();
}

// Tools are owned by the role that actually needs them: lesson plans and grading
// feedback are classroom work (teachers), while notes summarising and translation
// belong to the student workspace. The director keeps AI chat and performance
// insights only, so these endpoints refuse the director rather than merely
// hiding the tab.
function requireTeacher(req, res, next) {
  if (!isHomeroomTeacher(req.session) && !isSubjectTeacher(req.session)) {
    return res.status(403).json({ error: 'Forbidden. This tool is available to teachers.' });
  }
  next();
}

function requireStudentOnly(req, res, next) {
  if (req.portal !== 'student') {
    return res.status(403).json({ error: 'Forbidden. This tool is available to students.' });
  }
  next();
}

// School-wide performance insights expose every student's name and average, so
// they follow the same role split as the BnexusAI `school_performance` tool: the
// academic coordinator and the director only. A homeroom/subject teacher gets
// their own class tools through BnexusAI, not the whole-school view here.
function requireInsightsAccess(req, res, next) {
  if (!isAcademic(req.session) && !isDirector(req.session)) {
    return res.status(403).json({ error: 'Forbidden. Performance insights are available to the academic coordinator and the director.' });
  }
  next();
}

router.get('/status', requireStudentOrStaff, async (req, res) => {
  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  res.json({
    online: health.online,
    hasModel: health.hasModel,
    provider: health.provider,
    model: health.model,
    version: health.version,
    message: publicHealthMessage(health)
  });
});

// AI tutor + homework help: explain, hint or step-by-step solve. Works for both
// students and staff (a teacher can use it to prepare help for a class).
router.post('/tutor', requireStudentOrStaff, aiLimiter, async (req, res) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
  if (!subject) return res.status(400).json({ error: 'Please choose a subject.' });
  if (!question) return res.status(400).json({ error: 'Please type your question.' });
  if (question.length > 2000) return res.status(400).json({ error: 'Question must be 2000 characters or fewer.' });

  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
  }

  const grade = typeof req.body?.grade === 'string' ? req.body.grade.trim() : '';
  const mode = ['explain', 'hint', 'solve'].includes(req.body?.mode) ? req.body.mode : 'explain';

  // Students get their real profile (marks, attendance) so the tutor can give
  // personal advice. Failure here never blocks the answer — it just tutors
  // without the personal context.
  let profile = null;
  if (req.portal === 'student') {
    try {
      const { studentProfileText } = require('../services/schoolAnalytics');
      profile = await studentProfileText(req.session.school_id, req.session.student_id);
    } catch { /* keep tutoring without the profile */ }
  }

  const model = (await getUserPreferredModel(req.session)) || undefined;

  // Streaming mode (SSE): used by the AI Tutor chat so the reply reads out token
  // by token. Same request/validation, answer is streamed as `token` events then
  // a final `done` (or `error` + `done` if the model fails).
  const wantStream = req.body.stream === true || req.body.stream === 1 || req.body.stream === '1' || req.body.stream === 'true';
  if (wantStream) {
    const send = (obj) => { try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch {} };
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();
    const tutorOpts = {
      subject, grade, question, mode,
      history: Array.isArray(req.body?.history) ? req.body.history : [],
      profile, model
    };
    const reply = await aiTutorStream(tutorOpts, (delta) => send({ type: 'token', delta }));
    if (reply) send({ type: 'done' });
    else {
      send({ type: 'error', error: 'BnexusAI could not answer right now. Please try again.' });
      send({ type: 'done' });
    }
    return res.end();
  }

  const reply = await aiTutor({ subject, grade, question, mode, history: Array.isArray(req.body?.history) ? req.body.history : [], profile, model });
  if (!reply) return res.status(503).json({ error: 'BnexusAI could not answer right now. Please try again.' });
  res.json({ reply });
});

// Summarise / simplify / bullet-point long notes or textbook text.
router.post('/summarize', requireStudentOrStaff, requireStudentOnly, aiLimiter, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Please paste the text you want summarised.' });

  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
  }

  const style = ['summary', 'bullets', 'simplify'].includes(req.body?.style) ? req.body.style : 'summary';
  const model = (await getUserPreferredModel(req.session)) || undefined;
  const reply = await summarizeText({ text, style, model });
  if (!reply) return res.status(503).json({ error: 'BnexusAI could not summarise this right now. Please try again.' });
  res.json({ reply });
});

// Lesson-plan generator for teachers (HTML table).
router.post('/lesson-plan', requireStaff, requireTeacher, aiLimiter, async (req, res) => {
  const subject = typeof req.body?.subject === 'string' ? req.body.subject.trim() : '';
  const topic = typeof req.body?.topic === 'string' ? req.body.topic.trim() : '';
  if (!subject || !topic) return res.status(400).json({ error: 'Please enter both the subject and the topic.' });

  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
  }

  const model = (await getUserPreferredModel(req.session)) || undefined;
  const table = await generateLessonPlan({
    subject,
    topic,
    grade: typeof req.body?.grade === 'string' ? req.body.grade.trim() : '',
    duration: req.body?.duration,
    model
  });
  if (!table) return res.status(503).json({ error: 'BnexusAI could not build a lesson plan right now. Please try again.' });
  res.json({ table });
});

// Grading feedback: score suggestion + strengths + what to improve.
router.post('/feedback', requireStaff, requireTeacher, aiLimiter, async (req, res) => {
  const studentAnswer = typeof req.body?.studentAnswer === 'string' ? req.body.studentAnswer.trim() : '';
  if (!studentAnswer) return res.status(400).json({ error: 'Paste the student work you want feedback on.' });
  if (studentAnswer.length > 3000) return res.status(400).json({ error: 'Student work must be 3000 characters or fewer.' });

  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
  }

  const model = (await getUserPreferredModel(req.session)) || undefined;
  const feedback = await gradeFeedback({
    question: typeof req.body?.question === 'string' ? req.body.question.trim() : '',
    studentAnswer,
    rubric: typeof req.body?.rubric === 'string' ? req.body.rubric.trim() : '',
    model
  });
  if (!feedback) return res.status(503).json({ error: 'BnexusAI could not grade this right now. Please try again.' });
  res.json({ feedback });
});

// Fresh translation into Amharic / Afaan Oromoo / English / Spanish / French.
router.post('/translate', requireStudentOrStaff, requireStudentOnly, aiLimiter, async (req, res) => {
  const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
  if (!text) return res.status(400).json({ error: 'Please enter the text to translate.' });
  if (text.length > 2000) return res.status(400).json({ error: 'Text must be 2000 characters or fewer.' });
  const target = typeof req.body?.targetLang === 'string' ? req.body.targetLang : 'am';
  const model = (await getUserPreferredModel(req.session)) || undefined;
  const reply = await translateText(text, target, model);
  if (!reply) return res.status(503).json({ error: 'BnexusAI could not translate this right now. Please try again.' });
  res.json({ reply });
});

// Performance insights / at-risk students. Stats are computed from real marks
// server-side; only the narrative is generated.
router.post('/insights', requireStaff, requireInsightsAccess, aiLimiter, async (req, res) => {
  const statsText = await computeSchoolStats(req.session.school_id, {
    grade: typeof req.body?.grade === 'string' ? req.body.grade.trim() : '',
    section: typeof req.body?.section === 'string' ? req.body.section.trim() : ''
  });
  if (!statsText) return res.status(500).json({ error: 'Could not compute performance data.' });

  const health = await aiHealthCheck((await getUserPreferredModel(req.session)) || undefined);
  if (!health.online || !health.hasModel) {
    return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
  }

  const model = (await getUserPreferredModel(req.session)) || undefined;
  const reply = await generateInsights({ statsText, focus: req.body?.focus === 'atrisk' ? 'atrisk' : 'overview', model });
  if (!reply) return res.status(503).json({ error: 'BnexusAI could not analyse the data right now. Please try again.' });
  res.json({ reply, provider: activeProvider() });
});

async function computeSchoolStats(schoolId, { grade, section }) {
  const { Mark, Student } = require('../models');
  const filter = { schoolId };
  if (grade) filter.grade = grade;
  if (section) filter.section = section;

  const students = await Student.find(filter).select('studentId firstName lastName grade section').lean();
  if (!students.length) return null;

  const marks = await Mark.find({ schoolId }).populate('subjectId', 'name').lean();
  const sMap = {};
  students.forEach(s => { sMap[s.studentId] = s; });

  const totals = {};
  const counts = {};
  marks.forEach(m => {
    if (!sMap[m.studentId]) return;
    if (!totals[m.studentId]) { totals[m.studentId] = 0; counts[m.studentId] = 0; }
    totals[m.studentId] += m.score;
    counts[m.studentId]++;
  });

  let lines = `Student averages (grade ${grade || 'all'}, section ${section || 'all'}):\n`;
  const rows = Object.keys(totals).map(id => ({
    ...sMap[id],
    avg: Math.round((totals[id] / counts[id]) * 10) / 10
  })).sort((a, b) => b.avg - a.avg);

  rows.forEach((r) => {
    lines += `- ${r.firstName} ${r.lastName} (${r.grade}-${r.section}): ${r.avg}%\n`;
  });

  if (rows.length) {
    const classAvg = Math.round((rows.reduce((s, r) => s + r.avg, 0) / rows.length) * 10) / 10;
    lines += `Class average: ${classAvg}%\n`;
    lines += `Lowest: ${rows[rows.length - 1].firstName} ${rows[rows.length - 1].lastName} (${rows[rows.length - 1].avg}%)\n`;
    lines += `Highest: ${rows[0].firstName} ${rows[0].lastName} (${rows[0].avg}%)\n`;
  }
  return lines;
}

module.exports = router;