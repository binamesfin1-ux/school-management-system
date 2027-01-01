const express = require('express');
const router = express.Router();
const { Exam, ExamQuestion, Subject } = require('../models');
const { requireAdmin, requirePermission } = require('../middleware/auth');
const { examAuthorOnly, canManageExam } = require('../middleware/examAuthor');
const { requirePremium } = require('../services/premium');
const { PERMISSIONS } = require('../auth/permissions');
const { generateMCQQuestions, ollamaHealthCheck, publicHealthMessage, getUserPreferredModel } = require('../services/ai');
const { logAudit } = require('../services/audit');
const { ensureOllamaRunning } = require('../services/ollamaAutostart');
const {
  beginExamGeneration,
  finishExamGeneration,
  abortExamGeneration,
  isAbortError,
  CANCEL_GRACE_MS
} = require('../services/examGeneration');

// ---------------------------------------------------------------------------
// Exam AI readiness
//
// The authoring page asks this once before offering "AI Generate", so a teacher
// never starts a request that the provider cannot answer. `autoStarted` tells
// the page whether the local helper just brought the daemon up; `source` names
// the provider that will actually run the generation.
// ---------------------------------------------------------------------------
router.get('/ai-status', requireAdmin, async (req, res) => {
  try {
    const requested = typeof req.query.model === 'string' ? req.query.model.trim() : '';
    const preferred = requested || (await getUserPreferredModel(req.session)) || '';
    // Best-effort only. The helper is throttled and never rejects, and the
    // normal health probe below is authoritative either way.
    const auto = await ensureOllamaRunning({
      baseUrl: process.env.OLLAMA_BASE_URL || 'http://localhost:11434'
    });
    const health = await ollamaHealthCheck(preferred);
    return res.json({
      ...health,
      source: health.provider === 'openai' ? 'openai' : 'ollama',
      autoStarted: !!(auto && auto.started)
    });
  } catch {
    return res.status(500).json({ error: 'Server error' });
  }
});

// Kicks off background question generation. Returns immediately; the client polls
// GET /:examId/generation-status. Generation continues even if the admin leaves
// the page, so AI-driven work is never interrupted by navigation/refresh.
router.post('/:examId/generate-questions', requireAdmin, requirePremium, examAuthorOnly, async (req, res) => {
  const { examId } = req.params;
  const { subject, grade, difficulty, count } = req.body;
  try {
    const exam = await Exam.findOne({ _id: examId, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    // Generating writes questions onto the paper, so only someone who may
    // manage this exam (its creator or a teacher assigned to its subject) can
    // ask for a batch. Directors, academics and other teachers stay read-only.
    if (!(await canManageExam(req.session, exam))) {
      return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can generate questions for this exam.' });
    }
    if (exam.aiGenerating && exam.aiGenerating.generating) {
      return res.status(409).json({ error: 'Question generation is already in progress.' });
    }

    // Reference material feeds the prompt, so it is validated here — before any
    // provider call or job state is written. A runaway paste must not become a
    // multi-megabyte prompt (or a stored paper) just because the AI is online.
    const passage = typeof req.body.passage === 'string' ? req.body.passage : '';
    const constants = typeof req.body.constants === 'string' ? req.body.constants : '';
    const topics = typeof req.body.topics === 'string' ? req.body.topics : '';
    const focusArea = typeof req.body.focusArea === 'string' ? req.body.focusArea : '';
    const referenceTitle = typeof req.body.referenceTitle === 'string' ? req.body.referenceTitle.trim() : '';
    if (passage.length > 20000 || constants.length > 20000) {
      return res.status(400).json({ error: 'Reference material is limited to 20,000 characters each.' });
    }
    if (passage.length + constants.length > 16000) {
      return res.status(400).json({ error: 'Passage and constants are limited to 16,000 characters combined.' });
    }
    if (topics.length > 600) {
      return res.status(400).json({ error: 'The topic list is too long.' });
    }
    if (focusArea.length > 600) {
      return res.status(400).json({ error: 'The focus area is too long.' });
    }
    if (referenceTitle.length > 200) {
      return res.status(400).json({ error: 'The reference title is limited to 200 characters.' });
    }

    const preferredModel = (await getUserPreferredModel(req.session)) || undefined;
    const model = typeof req.body?.model === 'string' && req.body.model.trim()
      ? req.body.model.trim()
      : preferredModel;
    const health = await ollamaHealthCheck(model);
    if (!health.online || !health.hasModel) {
      return res.status(503).json({ error: publicHealthMessage(health) });
    }

    // Update every exam in the school (in case another tab navigates) and start.
    await Exam.updateOne({ _id: examId, schoolId: req.session.school_id }, {
      aiGenerating: { generating: true, type: 'questions', startedAt: new Date(), count: count || 5 }
    });
    const job = beginExamGeneration(examId);
    res.json({ started: true, examId });

    (async () => {
      try {
        const questions = await generateMCQQuestions({
          subject: subject || (exam.subjectId ? ((await Subject.findOne({ _id: exam.subjectId, schoolId: req.session.school_id })) || {}).name : 'General') || 'General',
          grade: grade || exam.gradeLevel,
          difficulty: difficulty || 'medium',
          count: count || 5,
          model,
          signal: job.signal,
          topics,
          focusArea,
          passage: passage || exam.referenceContent || '',
          constants: constants || exam.referenceConstants || '',
          referenceTitle: referenceTitle || exam.referenceTitle || ''
        });

        // The worker re-reads the flag before saving: a stop requested while the
        // model was still writing must drop the whole batch, not persist it and
        // then report it stopped.
        const latest = await Exam.findOne({ _id: examId, schoolId: req.session.school_id })
          .select('aiGenerating')
          .lean();
        const state = latest && latest.aiGenerating;
        if (!state || state.cancelRequested || job.signal.aborted) {
          await Exam.updateOne({ _id: examId, schoolId: req.session.school_id }, {
            aiGenerating: {
              generating: false,
              type: 'questions',
              cancelled: true,
              cancelledAt: (state && state.cancelledAt) || new Date(),
              finishedAt: new Date()
            }
          });
          return;
        }

        if (questions.length === 0) {
          await Exam.updateOne({ _id: examId, schoolId: req.session.school_id }, { aiGenerating: { generating: false, type: 'questions', error: 'Failed to generate questions.' } });
          return;
        }
        await ExamQuestion.insertMany(questions.map(q => ({ ...q, examId })));
        await Exam.updateOne({ _id: examId, schoolId: req.session.school_id }, { aiGenerating: { generating: false, type: 'questions', generated: questions.length, finishedAt: new Date() } });
        await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'ai_generate_questions', targetType: 'exam', targetId: examId, details: { count: questions.length } });
      } catch (e) {
        const cancelled = isAbortError(e) || job.signal.aborted;
        await Exam.updateOne({ _id: examId, schoolId: req.session.school_id }, {
          aiGenerating: cancelled
            ? { generating: false, type: 'questions', cancelled: true, cancelledAt: new Date(), finishedAt: new Date() }
            : { generating: false, type: 'questions', error: e.message || 'Generation failed' }
        }).catch(() => {});
      } finally {
        // Only this job's own registry entry may be released.
        finishExamGeneration(examId, job.token);
      }
    })();
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Polled by the client to re-attach to a running/finished generation. This is
// also where a stop that no worker acknowledged is closed after the grace
// period, so the page can never stay stuck on "Stopping…" forever.
router.get('/:examId/generation-status', requireAdmin, async (req, res) => {
  const { examId } = req.params;
  try {
    const exam = await Exam.findOne({ _id: examId, schoolId: req.session.school_id });
    if (!exam) return res.status(404).json({ error: 'Exam not found' });
    let state = exam.aiGenerating || { generating: false };

    if (state.generating && state.cancelRequested) {
      // Abort again in case the controller was re-registered after the stop.
      abortExamGeneration(examId);
      const cancelledAt = state.cancelledAt ? new Date(state.cancelledAt).getTime() : 0;
      if (!cancelledAt || Date.now() - cancelledAt > CANCEL_GRACE_MS) {
        state = {
          generating: false,
          type: 'questions',
          cancelled: true,
          cancelRequested: true,
          cancelledAt: state.cancelledAt || new Date(),
          finishedAt: new Date()
        };
        await Exam.updateOne(
          { _id: examId, schoolId: req.session.school_id },
          { $set: { aiGenerating: state } }
        );
        finishExamGeneration(examId);
      }
    }

    const total = await ExamQuestion.countDocuments({ examId });
    res.json({ aiGenerating: state, totalQuestions: total });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// A stop request is durable: the flag survives a refresh/restart, and the
// live in-process controller is aborted so the model stops promptly.
router.post(
  '/:examId/generation-stop',
  requireAdmin,
  requirePermission(PERMISSIONS.EXAMS_MANAGE),
  async (req, res) => {
    const { examId } = req.params;
    try {
      const exam = await Exam.findOne({ _id: examId, schoolId: req.session.school_id });
      if (!exam) return res.status(404).json({ error: 'Exam not found' });
      if (!(await canManageExam(req.session, exam))) {
        return res.status(403).json({ error: 'Only the exam creator or a teacher assigned to this subject can stop generation for this exam.' });
      }
      const state = exam.aiGenerating || {};
      if (!state.generating) {
        return res.json({ stopped: false });
      }
      if (!state.cancelRequested) {
        await Exam.updateOne(
          { _id: examId, schoolId: req.session.school_id },
          { $set: { 'aiGenerating.cancelRequested': true, 'aiGenerating.cancelledAt': new Date() } }
        );
        await logAudit({
          schoolId: req.session.school_id,
          actorType: 'admin',
          actorId: req.session.admin_id,
          action: 'ai_generation_stop',
          targetType: 'exam',
          targetId: examId,
          details: { requestedCount: state.count || 0 }
        });
      }
      abortExamGeneration(examId);
      return res.json({ stopped: true });
    } catch {
      return res.status(500).json({ error: 'Server error' });
    }
  }
);

module.exports = router;
