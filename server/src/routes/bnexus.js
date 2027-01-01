const express = require('express');
const router = express.Router();
const { Admin, Student } = require('../models');
const { ollamaHealthCheck, publicHealthMessage, DEFAULT_MODEL } = require('../services/ai');
const {
  normalizeMemory,
  sanitizeMemory,
  mergeMemory,
  clearMemory,
  extractMemory
} = require('../services/bnexusMemory');
const { buildUserContext } = require('../services/bnexusContext');
const { handleQuestion } = require('../services/bnexusEngine');
const { availableTools, tools } = require('../services/bnexusTools');
const { capabilityCatalog } = require('../services/bnexusCapabilities');
const { consumeExport } = require('../services/bnexusExports');
const { buildInsights } = require('../services/bnexusInsights');
const { sanitizeBlocks } = require('../services/bnexusBlocks');
const { premiumAccessRequired } = require('../services/premium');
const rateLimit = require('../middleware/rateLimit');

// BnexusAI accepts student and staff portals only. Platform administrators
// (superadmin) are explicitly refused: the AI workspace is not theirs.
const aiChatLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 30,
  scope: 'ai.bnexus.chat',
  message: 'BnexusAI is handling a lot of requests. Please wait a moment.'
});

router.get('/status', async (req, res) => {
  const health = await ollamaHealthCheck();
  res.json({
    online: health.online,
    hasModel: health.hasModel,
    provider: health.provider,
    model: health.model || DEFAULT_MODEL,
    message: publicHealthMessage(health)
  });
});

async function authorize(req) {
  const { getToken, verifyToken } = require('../middleware/auth');
  const token = getToken(req) || (req.cookies && req.cookies.token);
  if (!token) return { error: 401 };
  const payload = verifyToken(token);
  if (!payload) return { error: 401 };
  // Superadmin is not a BnexusAI user.
  if (payload.portal === 'superadmin') {
    return { error: 403, reason: 'superadmin' };
  }
  if (payload.portal !== 'student' && payload.portal !== 'admin') return { error: 401 };
  return { payload };
}

async function loadUser(payload) {
  if (payload.portal === 'student') {
    return Student.findOne({ schoolId: payload.school_id, studentId: payload.student_id });
  }
  return Admin.findById(payload.admin_id);
}

router.post('/', aiChatLimiter, async (req, res) => {
  const { payload, error, reason } = await authorize(req);
  if (error === 401) return res.status(401).json({ error: 'Unauthorized' });
  if (error === 403) {
    return res.status(403).json({ error: 'BnexusAI is not available to platform administrators.' });
  }

  const ctx = await buildUserContext(payload);
  if (!ctx) {
    return res.status(403).json({ error: 'Account is no longer active, or you are not a BnexusAI user.' });
  }
  void reason;

  const { action, message, model, history, memory, confirmId } = req.body;

  if (action === 'models') {
    // Provider-aware: a school on a Gemini/OpenAI key lists that provider's
    // models, and a plain Ollama deployment lists the pulled tags + configured
    // model exactly as before.
    const health = await ollamaHealthCheck();
    const models = health.online ? health.models : [];
    return res.json({
      models,
      defaultModel: health.model || DEFAULT_MODEL,
      online: health.online,
      hasModel: health.hasModel,
      provider: health.provider || 'ollama',
      message: publicHealthMessage(health)
    });
  }

  const user = await loadUser(payload);
  if (!user) return res.status(404).json({ error: 'User not found' });

  if (action === 'save_memory') {
    // A manual save is a patch: only the fields the client sent change, and
    // every value is trimmed, length-capped and checked for prompt injection
    // before it can ever reach a system prompt.
    if (!memory || typeof memory !== 'object' || Array.isArray(memory)) {
      return res.status(400).json({ error: 'Memory must be an object.' });
    }
    user.aiMemory = mergeMemory(user.aiMemory, sanitizeMemory(memory));
    user.markModified('aiMemory');
    await user.save();
    return res.json({ ok: true, memory: normalizeMemory(user.aiMemory) });
  }

  if (action === 'clear_memory') {
    // Wipe the personal profile but keep the chosen model, which is a platform
    // preference rather than a personal detail.
    user.aiMemory = clearMemory(user.aiMemory);
    user.markModified('aiMemory');
    await user.save();
    return res.json({ ok: true, memory: normalizeMemory(user.aiMemory) });
  }

  // Persist the model the user picks in the chat dropdown so every AI feature
  // (Practice Quiz, AI Tutor, study plans, …) uses the same choice.
  if (action === 'set_model') {
    const chosen = typeof model === 'string' ? model.trim() : '';
    if (!chosen) return res.status(400).json({ error: 'Model is required.' });
    user.aiMemory = mergeMemory(user.aiMemory, { model: chosen });
    user.markModified('aiMemory');
    await user.save();
    return res.json({ ok: true, model: chosen });
  }

  if (action === 'load_memory') {
    return res.json({ memory: normalizeMemory(user.aiMemory) });
  }

  // Name a chat thread from its first exchange. The client calls this once per
  // new conversation; a null title just leaves the provisional one in place.
  if (action === 'title') {
    const { generateChatTitle } = require('../services/ai');
    const preferred = model || (user.aiMemory && user.aiMemory.model) || undefined;
    const title = await generateChatTitle({
      firstUser: req.body.firstUser,
      firstAssistant: req.body.firstAssistant,
      model: preferred
    });
    return res.json({ title: title || '' });
  }

  if (action === 'quick_actions') {
    return res.json({ role: ctx.role, roleLabel: ctx.roleLabel, name: ctx.identity.name, actions: availableTools(ctx) });
  }

  if (action === 'insights') {
    const insights = await buildInsights(ctx);
    return res.json(insights);
  }

  if (action === 'capabilities') {
    return res.json({ role: ctx.role, roleLabel: ctx.roleLabel, capabilities: capabilityCatalog(ctx.role) });
  }

  if (action === 'health_check') {
    // Diagnostics are read-only and role-scoped. Teaching and student accounts
    // are refused before any collection is touched.
    const result = await tools.school_health_check(ctx);
    if (!result.ok) {
      return res.status(403).json({
        error: result.summary || 'School health diagnostics are not available to your role.'
      });
    }
    return res.json({ ...result, blocks: sanitizeBlocks(result.blocks) });
  }

  if (action === 'chat') {
    // Paid plans are dormant by default (every feature is free). When a
    // deployment turns PREMIUM_GATING on, check before any provider work so a
    // free school is told exactly why the chat is unavailable (402, not 503).
    if (await premiumAccessRequired(payload.school_id)) {
      return res.status(402).json({
        error: 'BnexusAI chat is a Pro plan feature. Ask your director to upgrade the school.',
        premiumRequired: true
      });
    }
    // Learn only from explicit self-description, then merge rather than replace
    // so one message can never wipe a profile the user built up over time.
    const learned = extractMemory(message || '');
    const rememberModel = typeof model === 'string' ? model.trim() : '';
    const nextMemory = mergeMemory(user.aiMemory, {
      ...learned,
      ...(rememberModel ? { model: rememberModel } : {})
    });
    if (JSON.stringify(nextMemory) !== JSON.stringify(normalizeMemory(user.aiMemory))) {
      user.aiMemory = nextMemory;
      user.markModified('aiMemory');
      await user.save();
    }

    // Streaming mode: the narration is delivered as Server-Sent Events, so a
    // slow local model shows its tokens as it generates instead of sitting in a
    // 90s hole and aborting. Non-narrated replies (help, denials, confirmations,
    // offline) still arrive whole as one `done` event.
    const wantStream = req.body.stream === true || req.body.stream === 1
      || req.body.stream === '1' || req.body.stream === 'true';
    if (!wantStream) {
      const payloadOut = await handleQuestion({ ctx, message, model, history, memory: nextMemory, confirmId });
      return res.json(payloadOut);
    }

    const send = (obj) => {
      try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch { /* client gone */ }
    };
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    // Keep-alive heartbeat. A slow model can spend a long time in prefill before
    // the first token; with no bytes on the wire the browser's fetch can be torn
    // down (and the client watchdog fires), which the user experiences as "no
    // response". A ping every 15s is ignored by the UI but keeps the stream open
    // and lets the client reset its watchdog.
    const heartbeat = setInterval(() => send({ type: 'ping', t: Date.now() }), 15000);

    let out;
    try {
      out = await handleQuestion({
        ctx,
        message,
        model,
        history,
        memory: nextMemory,
        confirmId,
        stream: {
          prelude: (o) => send({ type: 'prelude', ...o }),
          token: (d) => send({ type: 'token', delta: d })
        }
      });
    } catch {
      send({ type: 'error', error: 'Something went wrong while answering. Please try again.' });
      send({ type: 'done' });
      return res.end();
    } finally {
      clearInterval(heartbeat);
    }
    if (out._chunked) {
      if (out._streamError) send({ type: 'error', error: out._streamError });
      send({ type: 'done' });
    } else {
      send({ type: 'done', payload: out });
    }
    return res.end();
  }

  res.status(400).json({ error: 'Unknown action' });
});

// One-time, user- and school-bound CSV download for a confirmed AI export.
// The file is held in memory only; this route re-authorizes the caller, checks
// token ownership/expiry, consumes it, and never exposes a public upload path.
router.get('/export/:token', async (req, res) => {
  const { payload, error } = await authorize(req);
  if (error === 401) return res.status(401).json({ error: 'Unauthorized' });
  if (error === 403) {
    return res.status(403).json({ error: 'BnexusAI is not available to platform administrators.' });
  }
  if (payload.portal !== 'admin' || !payload.admin_id) {
    return res.status(403).json({ error: 'Data exports are director-only.' });
  }

  const file = consumeExport(req.params.token, {
    schoolId: payload.school_id,
    userId: payload.admin_id
  });
  if (!file) {
    return res.status(404).json({ error: 'That download has expired, was already used, or is not yours.' });
  }

  const filename = String(file.filename || 'export.csv').replace(/["\\\r\n]/g, '');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  return res.send(file.csv);
});

module.exports = router;