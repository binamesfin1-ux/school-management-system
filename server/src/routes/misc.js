const express = require('express');
const router = express.Router();
const { translateText, ollamaHealthCheck, publicHealthMessage, getUserPreferredModel } = require('../services/ai');
const { StudyPlan } = require('../models');
const { requireStudent } = require('../middleware/auth');
const { isStaleGeneration, STALE_MESSAGE } = require('../services/staleJobs');
const {
  normalizeStudyPlanDetails,
  buildPlanNotes,
  generateStructuredStudyPlan
} = require('../services/studyPlanner');

function cleanModel(value) {
  return typeof value === 'string' ? value.trim().slice(0, 120) : '';
}

// A plan still "generating" past the model timeout is a dead background job
// (process restart / crash). Mark it failed so the client stops polling.
async function failStaleStudyPlans(plans) {
  const stale = plans.filter(p => p.status === 'generating' && isStaleGeneration(p.createdAt));
  if (!stale.length) return;
  await StudyPlan.updateMany(
    { _id: { $in: stale.map(p => p._id) }, status: 'generating' },
    { status: 'failed', error: STALE_MESSAGE }
  );
  stale.forEach(p => { p.status = 'failed'; p.error = STALE_MESSAGE; });
}

// Study planner: kicks off background generation and saves to the DB so the plan
// survives refresh/navigation. The client polls GET /study-planner/plans.
router.post('/study-planner/generate', requireStudent, async (req, res) => {
  const body = req.body || {};
  const { school_id, student_id } = req.session;
  try {
    const details = normalizeStudyPlanDetails({
      ...body,
      grade: req.student?.grade,
      stream: req.student?.stream || ''
    });
    if (details.error) return res.status(400).json({ error: details.error });

    const model = cleanModel(body.model) || (await getUserPreferredModel(req.session)) || undefined;
    const health = await ollamaHealthCheck(model);
    if (!health.online || !health.hasModel) {
      return res.status(503).json({ error: publicHealthMessage(health), aiOffline: true });
    }

    const plan = await StudyPlan.create({
      schoolId: school_id,
      studentId: student_id,
      title: details.title || `Study plan (${details.days} days)`,
      subjects: details.subjects,
      days: details.days,
      difficulty: details.difficulty,
      notes: buildPlanNotes(details, '', []),
      startDate: details.startDate,
      endDate: details.endDate,
      source: 'manual',
      status: 'generating'
    });

    // Fire-and-forget background generation; never blocks the request. The
    // plan is persisted first so it survives refresh/navigation while the
    // selected model works.
    (async () => {
      try {
        const generated = await generateStructuredStudyPlan(details, model);
        if (!generated.ok) throw new Error(generated.error || 'Failed to generate study plan.');
        const built = generated.plan;
        await StudyPlan.updateOne({ _id: plan._id }, {
          status: 'ready',
          title: details.title || built.title || plan.title,
          items: built.items,
          html: built.html,
          notes: built.notes
        });
      } catch (e) {
        await StudyPlan.updateOne(
          { _id: plan._id },
          { status: 'failed', error: String(e.message || 'Generation failed').slice(0, 500) }
        );
      }
    })();

    res.json({ planId: String(plan._id), status: 'generating', model: model || null });
  } catch (err) {
    console.error('[misc.js] study planner start error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// List all plans for the student (most recent first). Client polls this.
router.get('/study-planner/plans', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plans = await StudyPlan.find({ schoolId: school_id, studentId: student_id }).sort({ createdAt: -1 });
    await failStaleStudyPlans(plans);
    res.json({ plans });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Fetch a single plan by id (used to poll a generating plan to ready).
router.get('/study-planner/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Not found' });
    if (plan.status === 'generating' && isStaleGeneration(plan.createdAt)) {
      await StudyPlan.updateOne(
        { _id: plan._id, schoolId: school_id, studentId: student_id, status: 'generating' },
        { status: 'failed', error: STALE_MESSAGE }
      );
      plan.status = 'failed';
      plan.error = STALE_MESSAGE;
    }
    res.json({ plan });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Delete a plan the student owns.
router.delete('/study-planner/:id', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const r = await StudyPlan.deleteOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!r.deletedCount) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Download a plan as an .html file.
router.get('/study-planner/:id/download', requireStudent, async (req, res) => {
  const { school_id, student_id } = req.session;
  try {
    const plan = await StudyPlan.findOne({ _id: req.params.id, schoolId: school_id, studentId: student_id });
    if (!plan) return res.status(404).json({ error: 'Not found' });
    if (plan.status !== 'ready') return res.status(400).json({ error: 'Plan is not ready yet.' });
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${plan.title}</title></head><body>${plan.html}</body></html>`;
    res.setHeader('Content-Type', 'text/html');
    res.setHeader('Content-Disposition', `attachment; filename="study-plan-${plan._id}.html"`);
    res.send(html);
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// Backwards-compatible immediate generate (used before async UI).
router.post('/study-planner', requireStudent, async (req, res) => {
  const body = req.body || {};
  try {
    const details = normalizeStudyPlanDetails({
      ...body,
      grade: req.student?.grade,
      stream: req.student?.stream || ''
    });
    if (details.error) return res.status(400).json({ error: details.error });
    const model = cleanModel(body.model) || (await getUserPreferredModel(req.session)) || undefined;
    const generated = await generateStructuredStudyPlan(details, model);
    if (!generated.ok) {
      return res.status(503).json({ error: generated.error || 'Failed to generate study plan. BnexusAI may be unavailable.' });
    }
    res.json({ table: generated.plan.html, plan: generated.plan });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/translate', requireStudent, async (req, res) => {
  const { text, targetLang } = req.body;
  try {
    if (!text) return res.status(400).json({ error: 'Text required.' });
    const lang = targetLang || 'am';
    const model = (await getUserPreferredModel(req.session)) || undefined;
    const translated = await translateText(text, lang, model);
    if (!translated) {
      return res.json({ translated: `🌐 [Translated to ${lang}]: ${text}` });
    }
    res.json({ translated });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/ollama-status', async (req, res) => {
  const health = await ollamaHealthCheck();
  res.json({ online: health.online, hasModel: health.hasModel, model: health.model, message: publicHealthMessage(health) });
});

router.post('/ai/moderation', requireStudent, async (req, res) => {
  const { content } = req.body;
  try {
    const { moderateMessage } = require('../services/ai');
    const result = await moderateMessage(content || '');
    res.json(result);
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
