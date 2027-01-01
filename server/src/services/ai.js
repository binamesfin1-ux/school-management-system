const axios = require('axios');
const { BNEXUS_SELF } = require('./bnexusIdentity');
const aiProviders = require('./aiProviders');

const OLLAMA_BASE = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';
const DEFAULT_MODEL = process.env.OLLAMA_MODEL || 'gemma4:31b-cloud';

// Production API-key configuration (OpenAI-compatible). When OPENAI_API_KEY is
// set, BnexusAI uses the remote provider; otherwise it falls back to the local
// Ollama instance. This keeps Ollama as the default for development while
// allowing a real provider in production without code changes.
const OPENAI_API_KEY = process.env.OPENAI_API_KEY || '';
const OPENAI_BASE_URL = process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1';
const OPENAI_MODEL = process.env.OPENAI_MODEL || 'gpt-4o-mini';
const OPENAI_TIMEOUT = parseInt(process.env.OPENAI_TIMEOUT || '110000', 10);

const USE_OPENAI = !!OPENAI_API_KEY;

function activeProvider() {
  // The provider that actually answered this request, when one has been
  // resolved (school key / Gemini / OpenAI). This keeps the cosmetic labels in
  // the AI routes honest on a Gemini deployment instead of saying "ollama".
  const hint = aiProviders.currentAIContext().resolvedProvider;
  if (hint && hint.provider) return hint.provider;
  if (process.env.OPENAI_API_KEY) return 'openai';
  if (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY) return 'google';
  return 'ollama';
}

// Every reply is answered by whichever provider the platform resolves for the
// request: a school's own key, GEMINI_API_KEY / OPENAI_API_KEY from the
// environment, or the local Ollama. Hosted providers go through the shared
// adapters in aiProviders; only a plain Ollama deployment reaches the local
// HTTP code below. Resolution is async because a school key is read from Mongo,
// so each helper awaits it before choosing a path.
async function hostedProvider(model) {
  try {
    const resolved = await aiProviders.resolveAIProvider({ requestedModel: model });
    if (resolved) aiProviders.rememberResolvedProvider(resolved);
    return resolved && resolved.kind !== 'ollama' ? resolved : null;
  } catch {
    return null;
  }
}

// Cloud models — the tag contains "-cloud" — are streamed by Ollama from its own
// servers, so they need an internet connection and a signed-in Ollama, but never a
// local download. Treat them as available whenever Ollama itself is reachable.
function isCloudModel(name) {
  return String(name || '').toLowerCase().includes('-cloud');
}

// Whether Ollama can actually serve the configured model: a cloud model needs no
// pull, everything else must appear in the pulled tag list. Tags are
// case-insensitive and may carry a variant (:latest, :31b-cloud), so compare the
// family name too — a configured "gemma4:31B-cloud" matches a pulled "gemma4:31b".
function haveModel(models, name) {
  const wanted = String(name || '').toLowerCase();
  if (!wanted) return models.length > 0;
  if (wanted.includes('-cloud')) return true;
  const base = wanted.split(':')[0];
  return models.some(m => {
    const tag = String(m).toLowerCase();
    return tag === wanted || tag === base || tag.startsWith(base + ':');
  });
}

// Cloud model tag naming ("-cloud") changed with Ollama 0.18.0. Older servers
// 404 on cloud requests, which used to look exactly like a dead model. Gate on
// the version so we can tell the user upgrade, instead of silently failing.
const CLOUD_MIN_VERSION = '0.18.0';

function versionAtLeast(version, min) {
  const parse = v => String(v || '').trim().split('.').map(n => parseInt(n, 10) || 0);
  const a = parse(version);
  const b = parse(min);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] || 0;
    const y = b[i] || 0;
    if (x !== y) return x > y;
  }
  return true;
}

// Whether a *specific* model name can actually be served, not just the default.
// A cloud model needs a recent-enough Ollama (and, at call time, sign-in +
// internet). A local model must be listed in the pulled tags.
function modelStatus(pulled, version, name) {
  const wanted = String(name || '').toLowerCase();
  if (wanted.includes('-cloud')) {
    if (!versionAtLeast(version, CLOUD_MIN_VERSION)) {
      return {
        ok: false,
        reason: `'${wanted}' is a cloud model and needs Ollama ${CLOUD_MIN_VERSION}+ (cloud model naming changed); you have ${version ? `version ${version}` : 'an unknown version'}.`
      };
    }
    return { ok: true, reason: '' };
  }
  if (!haveModel(pulled, wanted)) {
    return {
      ok: false,
      reason: `'${wanted || DEFAULT_MODEL}' is not pulled on this Ollama. Run: ollama pull ${wanted || DEFAULT_MODEL}`
    };
  }
  return { ok: true, reason: '' };
}

function healthMessage(wanted, version, status) {
  if (status.ok) {
    return isCloudModel(wanted)
      ? `BnexusAI is online. '${wanted}' is a cloud model — it needs a signed-in Ollama and internet to reply.`
      : 'BnexusAI is running and ready.';
  }
  return status.reason;
}

// The user's last-chosen model, persisted in their aiMemory by the chat. Every
// AI feature resolves it through here so the dropdown choice follows the user
// across Practice Quiz, AI Tutor, study plans, translations, etc.
async function getUserPreferredModel(session) {
  try {
    if (!session) return null;
    const { Admin, Student } = require('../models');
    const user = session.portal === 'student'
      ? await Student.findOne({ schoolId: session.school_id, studentId: session.student_id }).select('aiMemory').lean()
      : session.portal === 'admin'
        ? await Admin.findById(session.admin_id).select('aiMemory').lean()
        : null;
    const m = user && user.aiMemory && user.aiMemory.model;
    return typeof m === 'string' && m.trim() ? m.trim() : null;
  } catch {
    return null;
  }
}

// The chat touches the model provider several times per message (the engine, the
// agent and the route all want to know "is it up?"). Each probe is two HTTP round
// trips to Ollama, so the answer is cached for a few seconds and shared. This never
// masks a real failure: the actual generation call surfaces its own error, and a
// provider that just went down is noticed within the window.
const HEALTH_CACHE_MS = Number(process.env.BNEXUS_HEALTH_CACHE_MS || 15000);
let healthCache = { at: 0, key: '', value: null };
const healthInflight = new Map();

// Keep the existing name/export so existing callers work unchanged.
async function ollamaHealthCheck(modelName) {
  const key = String(modelName || '');
  const now = Date.now();
  if (healthCache.value && healthCache.key === key && now - healthCache.at < HEALTH_CACHE_MS) {
    return healthCache.value;
  }
  // Collapse concurrent probes for the same model into one round trip.
  if (healthInflight.has(key)) return healthInflight.get(key);
  const pending = checkHealth(modelName)
    .then((value) => {
      healthCache = { at: Date.now(), key, value };
      return value;
    })
    .finally(() => healthInflight.delete(key));
  healthInflight.set(key, pending);
  return pending;
}

async function checkHealth(modelName) {
  // Ask the provider that will actually answer, not just the local Ollama.
  // A school on a Gemini key with no Ollama installed used to look offline
  // here, which also hid every Gemini model from the chat dropdown.
  const hosted = await hostedProvider(modelName);
  if (hosted) {
    // The catalogue is a *hint*, not a readiness test. Fetching it used to
    // block every reply and could empty the dropdown on a slow link (the
    // Google list is ~30 KB and took 10-30 s here). Take the cached or
    // published models now and refresh in the background.
    const catalogue = aiProviders.providerMeta(hosted.provider).models || [];
    const cached = aiProviders.cachedProviderModels(hosted) || [];
    const models = [];
    for (const candidate of [hosted.model, ...cached, ...catalogue]) {
      const name = String(candidate || '');
      if (!name) continue;
      if (models.some((m) => m.toLowerCase() === name.toLowerCase())) continue;
      models.push(name);
    }
    aiProviders.listProviderModels(hosted, { timeout: 45000 }).catch(() => {});
    return {
      online: true,
      models,
      model: hosted.model,
      hasModel: true,
      provider: hosted.provider,
      message: `${hosted.label} is ready${hosted.model ? ` (${hosted.model})` : ''}.`
    };
  }

  // Provider resolution failed unexpectedly: keep the legacy env-only probe so
  // a platform OpenAI deployment still reports healthy.
  if (USE_OPENAI) {
    try {
      const res = await axios.get(`${OPENAI_BASE_URL}/models`, {
        headers: { Authorization: `Bearer ${OPENAI_API_KEY}` },
        timeout: 8000
      });
      return {
        online: true,
        models: (res.data.data || []).map(m => m.id),
        model: OPENAI_MODEL,
        hasModel: true,
        provider: 'openai',
        message: `BnexusAI is running with the production provider (${OPENAI_MODEL}).`
      };
    } catch  {
      return {
        online: false,
        models: [],
        model: OPENAI_MODEL,
        hasModel: false,
        provider: 'openai',
        message: 'BnexusAI production provider is not responding. Check OPENAI_API_KEY / OPENAI_BASE_URL.'
      };
    }
  }

  try {
    const [tagsRes, versionRes] = await Promise.all([
      axios.get(`${OLLAMA_BASE}/api/tags`, { timeout: 5000 }),
      axios.get(`${OLLAMA_BASE}/api/version`, { timeout: 5000 })
    ]);
    const pulled = (tagsRes.data.models || []).map(m => m.name);
    const version = (versionRes.data && versionRes.data.version) || '';
    const wanted = modelName ? String(modelName) : DEFAULT_MODEL;
    const status = modelStatus(pulled, version, wanted);
    // Always expose the configured model to clients even when it is a cloud model
    // (or not pulled yet) — the chat dropdown needs it to offer the switch, and a
    // cloud model is usable without a local download.
    const models = pulled.some(m => String(m).toLowerCase() === String(DEFAULT_MODEL).toLowerCase())
      ? pulled
      : [DEFAULT_MODEL, ...pulled];
    return {
      online: true,
      models,
      model: wanted,
      version,
      hasModel: status.ok,
      reason: status.reason,
      provider: 'ollama',
      message: healthMessage(wanted, version, status)
    };
  } catch  {
    return {
      online: false,
      models: [],
      model: modelName || DEFAULT_MODEL,
      version: '',
      hasModel: false,
      reason: 'unreachable',
      provider: 'ollama',
      message: 'The BnexusAI service could not be reached. It may be starting up or temporarily unavailable.'
    };
  }
}

// Aliased health check for newer callers; reports which provider is active.
const aiHealthCheck = ollamaHealthCheck;

// Student-facing status copy. The raw health object names environment
// variables and model installation steps that only an administrator should see.
function publicHealthMessage(health) {
  if (health?.online && health?.hasModel) return 'BnexusAI is ready.';
  if (health?.online && !health?.hasModel) {
    return 'BnexusAI is reachable, but the selected model is unavailable. Pick another model or try again later.';
  }
  return 'The BnexusAI service is temporarily unavailable. Please try again in a moment.';
}

// Turn an axios failure into a reason the user can actually act on. The engine
// used to swallow these, so a missing model, a cloud auth failure and a dead
// server all looked identical ("could not answer").
function describeModelError(err, model) {
  if (err && err.response) {
    const status = err.response.status;
    const body = err.response.data && (err.response.data.error || err.response.data.message || err.response.statusText);
    if (body && typeof body === 'string') return body;
    if (status === 404) return `Model '${model}' was not found on this Ollama server (it is not pulled, or needs Ollama ${CLOUD_MIN_VERSION}+).`;
    if (status === 401 || status === 403) return `Cloud model '${model}' needs a signed-in Ollama account and internet access. Run: ollama login`;
    return `Ollama returned HTTP ${status}.`;
  }
  if (err && err.code === 'ECONNABORTED') return `The model took too long to respond.`;
  if (err && err.code === 'ECONNREFUSED') return `Cannot reach Ollama at ${OLLAMA_BASE}. Is it running?`;
  return (err && err.message) ? err.message : 'Unknown model error.';
}

async function queryOpenAIDetailed(prompt, model = OPENAI_MODEL, opts = {}) {
  const numPredict = opts.numPredict || 600;
  try {
    const res = await axios.post(`${OPENAI_BASE_URL}/chat/completions`, {
      model,
      messages: [
        { role: 'system', content: 'You are BnexusAI, a helpful school AI assistant. Respond concisely and accurately.' },
        { role: 'user', content: prompt }
      ],
      temperature: 0.7,
      max_tokens: numPredict
    }, {
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      timeout: opts.timeout || OPENAI_TIMEOUT,
      // Background jobs pass the per-exam abort signal so a stop can cancel a
      // request that is already in flight.
      signal: opts.signal
    });
    const text = res.data?.choices?.[0]?.message?.content || '';
    return { ok: !!text, text, error: text ? '' : 'The provider returned an empty response.' };
  } catch (err) {
    return { ok: false, text: '', error: describeModelError(err, model) };
  }
}

async function queryOpenAI(prompt, model = OPENAI_MODEL, opts = {}) {
  const r = await queryOpenAIDetailed(prompt, model, opts);
  return r.ok ? r.text : null;
}

// Chat-shaped call. Same endpoint as before, but the caller supplies the full
// messages array (system + history + user) instead of a single pre-formatted
// prompt, so a conversation can be sent as roles rather than hand-glued tokens.
async function queryOpenAIChatDetailed(messages, model = OPENAI_MODEL, opts = {}) {
  const numPredict = opts.numPredict || 600;
  try {
    const res = await axios.post(`${OPENAI_BASE_URL}/chat/completions`, {
      model,
      messages,
      temperature: opts.temperature ?? 0.7,
      max_tokens: numPredict
    }, {
      headers: { Authorization: `Bearer ${OPENAI_API_KEY}`, 'Content-Type': 'application/json' },
      timeout: opts.timeout || OPENAI_TIMEOUT
    });
    const text = res.data?.choices?.[0]?.message?.content || '';
    return { ok: !!text, text, error: text ? '' : 'The provider returned an empty response.' };
  } catch (err) {
    return { ok: false, text: '', error: describeModelError(err, model) };
  }
}

// Detailed wrapper that says *why* a model failed instead of hiding it. The chat
// engine uses this to surface the real reason; queryOllama stays for callers
// that only care about the text.
async function queryOllamaDetailed(prompt, model = DEFAULT_MODEL, opts = {}) {
  // Hosted provider (school key or platform key) first; Ollama otherwise.
  const hosted = await hostedProvider(model);
  if (hosted) {
    const r = await aiProviders.promptComplete(hosted, prompt, {
      maxTokens: opts.numPredict || 600,
      temperature: opts.temperature,
      timeout: opts.timeout,
      signal: opts.signal
    });
    return { ok: r.ok, text: r.text, error: r.error };
  }
  // Route through the production provider when configured.
  if (USE_OPENAI) return queryOpenAIDetailed(prompt, model === DEFAULT_MODEL ? OPENAI_MODEL : model, opts);

  const numPredict = opts.numPredict || 600;
  try {
    // Ollama tags are conventionally lowercase, but /api/tags can report a tag
    // with upper-case letters (e.g. "gemma4:31B-cloud") even though generate only
    // accepts the lowercase form — an uppercase send 404s and makes the model look
    // dead while the other model works. Normalize here so both stay usable:
    // phi3:latest is untouched, gemma4:31B-cloud → gemma4:31b-cloud.
    const body = {
      model: String(model).toLowerCase(),
      prompt,
      stream: false,
      keep_alive: opts.keepAlive || '30m',
      options: {
        temperature: 0.7,
        num_predict: numPredict,
        ...(opts.numCtx ? { num_ctx: opts.numCtx } : {})
      }
    };
    // Exam generation asks for strict JSON and disables thinking tokens so the
    // whole budget goes to the paper instead of a hidden reasoning trace.
    if (opts.format) body.format = opts.format;
    if (opts.think !== undefined) body.think = !!opts.think;
    const res = await axios.post(`${OLLAMA_BASE}/api/generate`, body, { timeout: opts.timeout || 90000, signal: opts.signal });
    const text = (res.data && res.data.response) || '';
    return { ok: !!text, text, error: text ? '' : 'The model returned an empty response.' };
  } catch (err) {
    return { ok: false, text: '', error: describeModelError(err, String(model).toLowerCase()) };
  }
}

// Streaming variant used by the chat: tokens arrive as they are generated,
// exactly like `ollama run` in a terminal. A slow local model (phi3, …) feels
// responsive and a long reply can no longer die on a single wall-clock timeout.
// Tokens are delivered through `onToken(delta)`; the function still resolves
// with the full text so callers keep one code path. The OpenAI provider is fast
// and hosted, so it stays one-shot (the whole text is sent as one token burst).
async function queryOllamaDetailedStream(prompt, model = DEFAULT_MODEL, opts = {}, onToken) {
  const hosted = await hostedProvider(model);
  if (hosted) {
    const r = await aiProviders.promptCompleteStream(hosted, prompt, {
      maxTokens: opts.numPredict || 600,
      temperature: opts.temperature,
      timeout: opts.timeout,
      signal: opts.signal
    }, onToken);
    return { ok: r.ok, text: r.text, error: r.error };
  }
  if (USE_OPENAI) {
    const r = await queryOpenAIDetailed(prompt, model === DEFAULT_MODEL ? OPENAI_MODEL : model, opts);
    if (r.ok && typeof onToken === 'function') onToken(r.text);
    return r;
  }

  const modelLower = String(model || DEFAULT_MODEL).toLowerCase();
  const numPredict = opts.numPredict || 600;
  const controller = new AbortController();
  const watchdog = setTimeout(() => controller.abort(), opts.timeout || 240000);
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelLower,
        prompt,
        stream: true,
        keep_alive: opts.keepAlive || '30m',
        options: { temperature: 0.7, num_predict: numPredict }
      })
    });
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Ollama returned HTTP ${res.status}.`);
      err.response = { status: res.status, data: { error: body || undefined } };
      return { ok: false, text: '', error: describeModelError(err, modelLower) };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let chunk;
        try { chunk = JSON.parse(line); } catch { continue; }
        const token = chunk.response || '';
        if (token) {
          full += token;
          if (typeof onToken === 'function') onToken(token);
        }
      }
    }
    if (!full) return { ok: false, text: '', error: 'The model returned an empty response.' };
    return { ok: true, text: full.trim(), error: '' };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, text: '', error: 'The model took too long to respond.' };
    }
    return { ok: false, text: '', error: describeModelError(err, modelLower) };
  } finally {
    clearTimeout(watchdog);
  }
}

// ---- Chat API (/api/chat) -------------------------------------------------
// The BnexusAI chat and its agent planner talk to Ollama through /api/chat with
// a messages array, exactly like `ollama run`: Ollama applies the *model's own*
// chat template and stop tokens. The old /api/generate path hand-glued
// <|user|>/<|assistant|> markers that only match some models (phi3), so on the
// configured gemma model the assistant rambled, refused, and generated far more
// tokens than needed — slow, and prone to "as an AI developed by …" answers.
// Non-chat helpers (quiz/plan/translate) still use /api/generate below.

async function queryOllamaChatDetailed(messages, model = DEFAULT_MODEL, opts = {}) {
  const hosted = await hostedProvider(model);
  if (hosted) {
    const r = await aiProviders.chatComplete(hosted, messages, {
      maxTokens: opts.numPredict || 600,
      temperature: opts.temperature,
      timeout: opts.timeout,
      signal: opts.signal
    });
    return { ok: r.ok, text: r.text, error: r.error };
  }
  if (USE_OPENAI) return queryOpenAIChatDetailed(messages, model === DEFAULT_MODEL ? OPENAI_MODEL : model, opts);

  const numPredict = opts.numPredict || 600;
  try {
    const res = await axios.post(`${OLLAMA_BASE}/api/chat`, {
      model: String(model).toLowerCase(),
      messages,
      stream: false,
      keep_alive: opts.keepAlive || '30m',
      options: { temperature: opts.temperature ?? 0.7, num_predict: numPredict }
    }, { timeout: opts.timeout || 90000 });
    const text = (res.data && res.data.message && res.data.message.content) || '';
    return { ok: !!text, text, error: text ? '' : 'The model returned an empty response.' };
  } catch (err) {
    return { ok: false, text: '', error: describeModelError(err, String(model).toLowerCase()) };
  }
}

// Streaming chat variant. Tokens arrive as they are generated (each NDJSON line
// carries message.content) so the reply reads out live, like the CLI.
async function queryOllamaChatDetailedStream(messages, model = DEFAULT_MODEL, opts = {}, onToken) {
  const hosted = await hostedProvider(model);
  if (hosted) {
    const r = await aiProviders.chatCompleteStream(hosted, messages, {
      maxTokens: opts.numPredict || 600,
      temperature: opts.temperature,
      timeout: opts.timeout,
      signal: opts.signal
    }, onToken);
    return { ok: r.ok, text: r.text, error: r.error };
  }
  if (USE_OPENAI) {
    const r = await queryOpenAIChatDetailed(messages, model === DEFAULT_MODEL ? OPENAI_MODEL : model, opts);
    if (r.ok && typeof onToken === 'function') onToken(r.text);
    return r;
  }

  const modelLower = String(model || DEFAULT_MODEL).toLowerCase();
  const numPredict = opts.numPredict || 600;
  const controller = new AbortController();
  const watchdog = setTimeout(() => controller.abort(), opts.timeout || 240000);
  try {
    const res = await fetch(`${OLLAMA_BASE}/api/chat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify({
        model: modelLower,
        messages,
        stream: true,
        keep_alive: opts.keepAlive || '30m',
        options: { temperature: opts.temperature ?? 0.7, num_predict: numPredict }
      })
    });
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '');
      const err = new Error(`Ollama returned HTTP ${res.status}.`);
      err.response = { status: res.status, data: { error: body || undefined } };
      return { ok: false, text: '', error: describeModelError(err, modelLower) };
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';
    let buffer = '';
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line) continue;
        let chunk;
        try { chunk = JSON.parse(line); } catch { continue; }
        const token = (chunk.message && chunk.message.content) || '';
        if (token) {
          full += token;
          if (typeof onToken === 'function') onToken(token);
        }
      }
    }
    if (!full) return { ok: false, text: '', error: 'The model returned an empty response.' };
    return { ok: true, text: full.trim(), error: '' };
  } catch (err) {
    if (err && err.name === 'AbortError') {
      return { ok: false, text: '', error: 'The model took too long to respond.' };
    }
    return { ok: false, text: '', error: describeModelError(err, modelLower) };
  } finally {
    clearTimeout(watchdog);
  }
}

async function queryOllama(prompt, model = DEFAULT_MODEL, opts = {}) {
  const r = await queryOllamaDetailed(prompt, model, opts);
  return r.ok ? r.text : null;
}

function extractJson(raw) {
  if (!raw) return null;
  const text = raw.replace(/```json/gi, '').replace(/```/g, '').trim();

  // The outermost value is whichever bracket opens first. This ordering matters:
  // both question generators ask for an ARRAY of objects, and scanning for '{'
  // first returned the first inner object instead of the array, so every
  // generated quiz/exam silently came back as zero questions.
  const bracketStart = text.indexOf('[');
  const braceStart = text.indexOf('{');

  const outerFirst = bracketStart !== -1 && (braceStart === -1 || bracketStart < braceStart);
  const first = outerFirst ? bracketStart : braceStart;
  const last = outerFirst ? text.lastIndexOf(']') : text.lastIndexOf('}');

  if (first !== -1 && last > first) {
    try { return JSON.parse(text.substring(first, last + 1)); } catch { /* fall through */ }
  }

  // The other shape, for models that wrapped the wrong one in prose.
  const other = outerFirst ? '{' : '[';
  const otherCloser = outerFirst ? '}' : ']';
  const otherFirst = text.indexOf(other);
  const otherLast = text.lastIndexOf(otherCloser);
  if (otherFirst !== -1 && otherLast > otherFirst) {
    try { return JSON.parse(text.substring(otherFirst, otherLast + 1)); } catch { /* fall through */ }
  }
  return null;
}

const IDENTITY_OVERRIDES = [
  {
    test: (m) => /who created|who made|who developed|who built|who owns|who powers|what company|which company|who is behind|biniam mesfin/i.test(m),
    response: "I am BnexusAI, created by Biniam Mesfin — a student at Nejo Ifa Boru — as the resident intelligence of this school platform. I'm not a product of any outside company; I am part of EduOS."
  },
  {
    test: (m) => /are you (?:chatgpt|gpt|openai|microsoft|google|copilot|gemini|claude|bard|an? llm|a language model|a large language model)|(?:developed|created|made|built|trained) by (?:openai|microsoft|google|anthropic|meta|deepseek)|what (?:model|llm) are you/i.test(m),
    response: "No — I am BnexusAI, made by Biniam Mesfin for this school. I am not ChatGPT, Copilot, Gemini or Claude, and no other company built me."
  },
  {
    test: (m) => /who are you|what is your name|what('s| is) your name|tell me about yourself/i.test(m),
    response: 'I am BnexusAI, the resident intelligence of EduOS — a powerful agentic AI assistant designed and created by Biniam Mesfin, a student at Nejo Ifa Boru.'
  },
  {
    test: (m) => /who is biniam/i.test(m),
    response: 'Biniam Mesfin is a student at Nejo Ifa Boru who created and programmed me (BnexusAI) to be the resident intelligence of this school platform.'
  }
];

function checkIdentityOverride(message) {
  for (const rule of IDENTITY_OVERRIDES) {
    if (rule.test(message)) return rule.response;
  }
  return null;
}

async function moderateMessage(content, model) {
  const prompt = `You are a school chat safety AI. Analyze this student message strictly. Detect: bullying, romantic/sexual behavior, spam, cheating, threats, inappropriate content.
Message: "${content}"
Respond ONLY valid JSON: {"flagged": bool, "classification":"Safe|Bullying|Romance|Spam|Cheating|Threat|Inappropriate", "severity":0-100, "behavioral_impact":0-10}`;
  const raw = await queryOllama(prompt, model);
  const result = extractJson(raw);
  if (!result) {
    return { flagged: false, classification: 'Safe', severity: 0, behavioral_impact: 0 };
  }
  return {
    flagged: !!result.flagged,
    classification: result.classification || 'Safe',
    severity: Math.min(100, Math.max(0, parseInt(result.severity) || 0)),
    behavioral_impact: Math.min(10, Math.max(0, parseInt(result.behavioral_impact) || 0))
  };
}

// Exam topics arrive either as a comma-separated paste or an array. Keep the
// author's first spelling, drop blanks/duplicates case-insensitively, and cap
// the list so a runaway paste cannot fill the prompt.
function examTopics(input) {
  const parts = Array.isArray(input) ? input : String(input == null ? '' : input).split(',');
  const seen = new Set();
  const out = [];
  for (const part of parts) {
    const text = String(part == null ? '' : part).trim();
    if (!text) continue;
    const key = text.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(text);
    if (out.length >= 12) break;
  }
  return out;
}

// Shared instruction for every prompt that can produce maths or science text.
// The client renders LaTeX with KaTeX, but only when the model wraps formulas in
// standard delimiters instead of leaving commands like \text{} or ^ bare.
const MATH_FORMAT_RULE = 'For any mathematics, science formula or unit, use standard LaTeX wrapped in $...$ for inline expressions (e.g. $8\\text{ m}^3/\\text{min}$, $x^2 + 1$) and $$...$$ for display equations. Never leave LaTeX commands or carets outside math delimiters.';

function clipReference(value, max) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return '';
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n[The rest was cut off.]`;
}

function examQuestionTotal(count) {
  const requested = parseInt(count, 10);
  if (!Number.isFinite(requested) || requested < 1) return 5;
  return Math.min(requested, 20);
}

// One prompt builder for every exam paper, so the passage, constants sheet and
// topic list can never bleed into each other or be silently omitted.
function buildExamQuestionPrompt({
  subject, grade, difficulty, count, topics, focusArea, passage, constants, referenceTitle
} = {}) {
  const total = examQuestionTotal(count);
  const lines = [
    `Write ${total} multiple-choice questions for a school exam.`,
    `Subject: ${subject || 'General'}`
  ];
  if (grade !== undefined && grade !== null && grade !== '') lines.push(`Grade: ${grade}`);
  if (difficulty) lines.push(`Difficulty: ${difficulty}`);
  const topicList = examTopics(topics);
  if (topicList.length) lines.push(`Topics: ${topicList.join(', ')}`);
  const focusText = clipReference(focusArea, 1000);
  if (focusText) lines.push(`Focus area: ${focusText}`);

  const passageText = clipReference(passage, 6000);
  if (passageText) {
    lines.push(
      '',
      `READING PASSAGE${referenceTitle ? ` — ${referenceTitle}` : ''}:`,
      passageText,
      'Every question must be answerable from the reading passage alone.'
    );
  }
  const constantsText = clipReference(constants, 3000);
  if (constantsText) {
    lines.push('', 'CONSTANTS AND FORMULAS:', constantsText);
  }

  lines.push(
    '',
    'Requirements:',
    '- Each question has exactly 4 options',
    '- exactly 1 correct option',
    '- Age-appropriate content, no duplicate options and no duplicate questions',
    '- Provide "correct_index" (0-3) and "correct_answer" (the exact option text)',
    `- ${MATH_FORMAT_RULE}`,
    '- Respond ONLY as a valid JSON array:',
    '[{"question_text":"...","options":["a","b","c","d"],"correct_index":0,"correct_answer":"exact option text","points":1}]'
  );
  return lines.join('\n');
}

// Resolve the many shapes a model can return (plain array, {questions,answers},
// {items:[...]}) into the one row shape the exam screens store. Unsafe rows are
// dropped rather than guessed: four distinct options, a resolvable key, no
// duplicate text, and points clamped to a sensible range.
function normalizeGeneratedExamQuestions(input, maxCount = 20) {
  const container = input && !Array.isArray(input) && typeof input === 'object' ? input : null;
  let rows = Array.isArray(input) ? input : null;
  if (!rows && container) {
    if (Array.isArray(container.questions)) rows = container.questions;
    else {
      const key = Object.keys(container).find((k) => Array.isArray(container[k]));
      if (key) rows = container[key];
    }
  }
  if (!Array.isArray(rows)) return [];
  const fallbackAnswers = container && Array.isArray(container.answers) ? container.answers : [];
  const requested = parseInt(maxCount, 10);
  const limit = Math.max(1, Math.min(Number.isFinite(requested) ? requested : 20, 50));
  const out = [];
  const seen = new Set();

  for (let i = 0; i < rows.length && out.length < limit; i += 1) {
    const raw = rows[i];
    if (!raw || typeof raw !== 'object') continue;
    const text = String(
      raw.question_text ?? raw.questionText ?? raw.question ?? raw.text ?? raw.prompt ?? ''
    ).trim();
    const textKey = text.toLowerCase().replace(/\s+/g, ' ');
    if (!text || seen.has(textKey)) continue;

    const optionsRaw = raw.options ?? raw.choices;
    if (!Array.isArray(optionsRaw) || optionsRaw.length !== 4) continue;
    const options = optionsRaw.map((o) => String(o == null ? '' : o).trim());
    if (options.some((o) => !o)) continue;
    const distinct = new Set(options.map((o) => o.toLowerCase().replace(/\s+/g, ' ')));
    if (distinct.size !== 4) continue;

    let correctAnswer = null;
    const indexRaw = raw.correct_index ?? raw.correctIndex;
    if (indexRaw !== undefined && indexRaw !== null && indexRaw !== '') {
      const idx = parseInt(indexRaw, 10);
      if (Number.isInteger(idx) && idx >= 0 && idx < 4) correctAnswer = options[idx];
    }
    if (!correctAnswer) {
      const answerRaw = raw.correct_answer ?? raw.correctAnswer ?? raw.correct ?? raw.answer ?? fallbackAnswers[i];
      correctAnswer = matchCorrectAnswer(answerRaw, options);
    }
    if (!correctAnswer) continue;

    const requestedPoints = parseInt(raw.points, 10);
    const points = Number.isFinite(requestedPoints) && requestedPoints > 0
      ? Math.min(requestedPoints, 5)
      : 1;
    seen.add(textKey);
    out.push({ questionText: text, options, correctAnswer, points });
  }
  return out;
}

async function generateMCQQuestions({
  subject, grade, difficulty, count, model, topics, focusArea, passage, constants, referenceTitle, signal
}) {
  const total = examQuestionTotal(count);
  const prompt = buildExamQuestionPrompt({
    subject, grade, difficulty, count: total, topics, focusArea, passage, constants, referenceTitle
  });
  // A passage or constants sheet needs a wider window; ordinary papers stay on
  // the smaller one so local models keep their usual speed.
  const referenceChars = String(passage || '').length + String(constants || '').length;
  const numCtx = referenceChars > 2000 ? 16384 : 4096;
  const numPredict = Math.max(1024, Math.min(8192, total * 320));
  const result = await queryOllamaDetailed(prompt, model, {
    timeout: 90000,
    signal,
    numPredict,
    numCtx,
    format: 'json',
    think: false
  });
  if (!result.ok) throw new Error(result.error || 'The AI model could not answer.');
  const questions = normalizeGeneratedExamQuestions(extractJson(result.text), total);
  if (!questions.length) throw new Error('The AI returned no usable questions for this paper.');
  return questions;
}

function normalizeCorrect(answer, options) {
  const letters = { A: 0, B: 1, C: 2, D: 3 };
  if (letters[answer.trim().toUpperCase()] !== undefined) {
    return options[letters[answer.trim().toUpperCase()]];
  }
  const optionRegex = /^option\s+([A-D])$/i;
  const m = answer.trim().match(optionRegex);
  if (m && letters[m[1]] !== undefined) {
    return options[letters[m[1]]];
  }
  const found = options.find(o => o.trim().toLowerCase() === answer.trim().toLowerCase());
  if (found) return found;
  const fuzzy = options.find(o => o.trim().toLowerCase().includes(answer.trim().toLowerCase())
    || answer.trim().toLowerCase().includes(o.trim().toLowerCase()));
  if (fuzzy) return fuzzy;
  return options[0];
}

// Resolve a model's "correct_answer" to the exact option text, or null when it
// cannot be matched with confidence. Unlike normalizeCorrect — which falls back
// to options[0] for legacy callers — this never guesses, because a silently wrong
// exam key is far worse than a dropped question. Used for official exam MCQ keys.
function matchCorrectAnswer(answer, options) {
  const raw = typeof answer === 'string' ? answer.trim() : '';
  if (!raw || !Array.isArray(options) || options.length === 0) return null;

  // A bare option letter, optionally written as "A)", "(A)" or "A.".
  const letter = raw.match(/^\(?([A-Da-d])\)?[.):]?$/);
  if (letter) {
    const idx = letter[1].toUpperCase().charCodeAt(0) - 65;
    return idx >= 0 && idx < options.length ? options[idx] : null;
  }
  // "Option B" style.
  const optionWord = raw.match(/^option\s+([A-Da-d])$/i);
  if (optionWord) {
    const idx = optionWord[1].toUpperCase().charCodeAt(0) - 65;
    return idx >= 0 && idx < options.length ? options[idx] : null;
  }

  const norm = s => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');
  const target = norm(raw);
  const exact = options.find(o => norm(o) === target);
  if (exact) return exact;

  // Substring match, but only when the shorter side is long enough that a
  // coincidental overlap (e.g. "two" inside "twenty") cannot fool it.
  const fuzzy = options.find(o => {
    const on = norm(o);
    if (on.length < 3 || target.length < 3) return false;
    return on.includes(target) || target.includes(on);
  });
  return fuzzy || null;
}

async function translateText(text, targetLang = 'am', model) {
  const langs = { am: 'Amharic', om: 'Afaan Oromoo', en: 'English', es: 'Spanish', fr: 'French' };
  const langName = langs[targetLang] || 'Amharic';
  const prompt = `Translate the following text accurately into ${langName}. Output ONLY the translated text, nothing else.\nText: "${text}"`;
  const result = await queryOllama(prompt, model, { numPredict: 300 });
  if (!result) return null;
  return result.trim().replace(/^["']|["']$/g, '');
}

async function generateStudyPlan({ subjects, days, difficulty, model }) {
  const eesSubjects = subjects.filter(s => s.isEes);
  const normalSubjects = subjects.filter(s => !s.isEes);
  const prompt = `Create a study plan table in HTML for a student.
Subjects (with decisive subjects getting 60% more time):
${eesSubjects.length ? 'Decisive (priority): ' + eesSubjects.map(s => s.name).join(', ') : 'None'}
${normalSubjects.length ? 'Regular: ' + normalSubjects.map(s => s.name).join(', ') : 'None'}
Days: ${days}
Difficulty: ${difficulty}
Rules:
- Decisive subjects get 60% more time
- 15-minute breaks every 2 hours
- Max 8 hours per day
- Higher difficulty = more revision time
- ${MATH_FORMAT_RULE}
Return ONLY an HTML table with inline styles. Columns: Day | Time | Subject | Topic/Pages | Duration.`;
  const result = await queryOllama(prompt, model, { timeout: 90000 });
  if (!result) return null;
  const tableMatch = result.match(/<table[\s\S]*<\/table>/i);
  return tableMatch ? tableMatch[0] : null;
}

const GUIDE_STUDENT = `EduOS platform guide (what you can do for this student):
- If a "Student profile" block is present below, it holds REAL data (marks, attendance, practice quiz scores). Answer score questions truthfully from it. Never invent or guess marks.
- Give personal advice: point out weaker subjects, praise strengths, suggest a study routine, and reassure them before exams.
- Explain how to use the system when asked. The student's menus are:
  Overview: Dashboard, Events, Timetable, Attendance
  Learning: Learning resources, Exams, Exam History, Study Planner, Practice Quiz, AI Tutor, Assignments, Discussion
  Progress: Report Card, Analytics, Subject Analytics
  Campus: Communication Center, Polls, Vote & Rate, Behavior, BnexusAI
  Money & leave: My Fees, Request Leave
  Account: Profile
- Practical help you can suggest: "Study Planner" builds a revision timetable, "Practice Quiz" self-tests a topic, "AI Tutor" gives step-by-step homework help, "Exam History" reviews past results, "Exam" page shows upcoming exams, "Report Card" shows official grades.
- Keep answers short, warm, encouraging and in simple language.`;

const GUIDE_ADMIN = `EduOS platform guide (what you can do for this staff member):
- If a "School performance stats" block is present below, it holds REAL aggregate data. Answer questions about it truthfully; never invent numbers.
- Explain the platform when asked. Staff menus: Overview (Dashboard, Analytics Report, Activity Log, Export), People (Students, Transfers, School Workers, Staff Categories, Leave & Absence), Academics (Subjects, Timetable, Attendance, Exams, Print Class Results, Report Cards, Exam Gateway, Learning Resources, AI Tools), Campus (Events, Chat Monitor, Discussion Moderation, Family Portal, Polls, BnexusAI), Finance (Student Fees, Ads), Account (Settings, Profile).
- Practical help: generating exam or practice-quiz questions, lesson plans, summarising notes, grading feedback, performance insights, translations.
- Keep answers short and practical.`;

function buildSystemContext({ role, memory, performanceStats, studentProfile }) {
  const isAdmin = role === 'admin';
  let ctx = `${BNEXUS_SELF}\n\nYou are now speaking with a ${role} inside EduOS.`;
  ctx += `\n\n${isAdmin ? GUIDE_ADMIN : GUIDE_STUDENT}`;

  const knownAbout = [];
  if (memory && memory.name) knownAbout.push(memory.name);
  if (memory && memory.job) knownAbout.push(memory.job);
  if (memory && memory.hobbies) knownAbout.push(memory.hobbies);
  if (memory && memory.notes) knownAbout.push(memory.notes);
  if (knownAbout.length) {
    ctx += `\n\nWhat you already know about this user:\n- ${knownAbout.join('\n- ')}`;
  }

  if (studentProfile) {
    ctx += `\n\nStudent profile (real data — use it for marks and advice):\n${studentProfile}`;
  }
  if (performanceStats) {
    ctx += `\n\nSchool performance stats:\n${performanceStats}`;
  }
  return ctx;
}

function autoExtractMemory(text) {
  const memory = {};
  const nameRegex = /(?:my name is|call me|this is|i am)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/i;
  const nameMatch = text.match(nameRegex);
  if (nameMatch) memory.name = nameMatch[1].trim();

  const jobRegex = /(?:i work as|my job is|i am a|i'm a)\s+([a-zA-Z ]+)/i;
  const jobMatch = text.match(jobRegex);
  if (jobMatch) {
    const job = jobMatch[1].trim();
    if (!/student|teacher|admin/i.test(job)) memory.job = job;
  }

  const hobbyRegex = /(?:my hobby is|i like to|i love to|i enjoy)\s+([a-zA-Z ,]+)/i;
  const hobbyMatch = text.match(hobbyRegex);
  if (hobbyMatch) memory.hobbies = hobbyMatch[1].trim().replace(/\.$/, '');

  return memory;
}

async function generateFamilyReport({ studentName, semester, academicYear, subjects, average, passMark, attendanceRate, trend, model }) {
  const prompt = `Write an encouraging, plain-language family progress report for a parent.
Student: ${studentName}
Semester: ${semester}, Academic year: ${academicYear}
Per-subject marks (name: score): ${subjects.map(s => `${s.name}: ${s.score}`).join(', ') || 'N/A'}
Overall average: ${average}, Pass mark: ${passMark}
Attendance rate: ${attendanceRate}%
Performance trend vs previous semester: ${trend}

Requirements:
- Very short narrative (2-3 sentences) about overall performance
- A bullet list of 3 concrete recommendations for the family (e.g. increase study time in weakest subjects, attend tutorials, consult specific teachers)
- Mention the weakest and strongest subjects by name
- Keep tone warm and supportive; avoid jargon
- ${MATH_FORMAT_RULE}
- Return plain text with a "Recommendations:" line followed by bullet points (- )`;
  const raw = await queryOllama(prompt, model, { timeout: 90000, numPredict: 500 });
  if (!raw || !raw.trim()) return null;
  // Strip the repeated question text some models echo back.
  let out = raw.replace(/Write an encouraging[, ]*(plain-language)? family progress report .*?Requirements:/is, '').trim();
  return out;
}

// Student self-test quiz. The student supplies the subject, the topic, how hard
// it should be and how many questions they want; the model writes the quiz.
//
// Two things this must survive, because local models do both constantly:
//   1. The model answers with a letter or "Option B" instead of the option text.
//      normalizeCorrect already maps that, so reuse it rather than reimplementing.
//   2. The model returns fewer questions than asked, or returns malformed rows.
//      Those rows are dropped and the caller is told how many actually arrived,
//      so a short quiz is visible instead of silently padded with junk.
const DIFFICULTY_BRIEF = {
  easy: 'recall and recognition only. Every answer is stated directly in the textbook.',
  medium: 'standard exam questions. Some recall, some application of two steps.',
  hard: 'multi-step reasoning, analysis and synthesis. Avoid trivia and definitional recall.'
};

const PRACTICE_TYPES = ['mcq', 'true_false', 'mixed'];

// A student picks one style in the UI; older callers send nothing. "mixed" is
// expanded here so the prompt can describe both formats explicitly.
function normalizePracticeTypes(questionTypes) {
  const raw = Array.isArray(questionTypes) ? questionTypes : [questionTypes];
  const picked = new Set(
    raw
      .filter(Boolean)
      .map(t => String(t).toLowerCase())
      .filter(t => PRACTICE_TYPES.includes(t))
  );
  if (!picked.size) return ['mcq'];
  if (picked.has('mixed')) return ['mcq', 'true_false'];
  return [...picked];
}

function looksTrueFalse(options) {
  if (options.length !== 2) return false;
  const a = options[0].toLowerCase();
  const b = options[1].toLowerCase();
  return (a === 'true' || a === 't') && (b === 'false' || b === 'f');
}

// True/false answers arrive as booleans, 0/1 or the words themselves. Keeping
// this separate from resolveCorrectIndex means a 4-option question can never be
// mistaken for a two-option one.
function resolveTrueFalseIndex(q) {
  const rawIndex = q?.correct_index ?? q?.correctIndex;
  if (typeof rawIndex === 'boolean') return rawIndex ? 0 : 1;
  const parsed = parseInt(rawIndex, 10);
  if (parsed === 0 || parsed === 1) return parsed;

  const answer = q?.correct_answer ?? q?.correctAnswer ?? q?.answer ?? q?.correct;
  if (typeof answer === 'boolean') return answer ? 0 : 1;
  const text = String(answer ?? '').trim().toLowerCase();
  if (['true', 't', 'yes', 'a', 'option a', '1'].includes(text)) return 0;
  if (['false', 'f', 'no', 'b', 'option b', '0'].includes(text)) return 1;
  return null;
}

function shuffleCopy(list) {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function shuffleQuestionOptions(question) {
  const pairs = question.options.map((text, index) => ({ text, index }));
  const mixed = shuffleCopy(pairs);
  return {
    ...question,
    options: mixed.map(p => p.text),
    correctIndex: mixed.findIndex(p => p.index === question.correctIndex)
  };
}

async function generatePracticeQuiz({
  subject,
  topic,
  difficulty = 'medium',
  count = 5,
  gradeLevel = '',
  model,
  instructions = '',
  questionTypes = ['mcq'],
  randomizeQuestions = false,
  randomizeOptions = false
}) {
  const wanted = Math.min(20, Math.max(1, parseInt(count, 10) || 5));
  const brief = DIFFICULTY_BRIEF[difficulty] || DIFFICULTY_BRIEF.medium;
  const types = normalizePracticeTypes(questionTypes);
  const wantsMcq = types.includes('mcq');
  const wantsTrueFalse = types.includes('true_false');

  // Ask for a few extra so that dropping malformed rows still leaves `wanted`
  // questions. Asking for exactly N is how you end up serving a 6-question
  // "10 question" quiz.
  const askFor = wanted + 3;
  const task = wantsMcq && wantsTrueFalse
    ? `Write exactly ${askFor} questions, alternating multiple-choice and true-or-false questions.`
    : wantsTrueFalse
      ? `Write exactly ${askFor} true-or-false questions.`
      : `Write exactly ${askFor} multiple-choice questions.`;

  const formatRules = [];
  if (wantsMcq) {
    formatRules.push('- Multiple-choice questions have EXACTLY 4 options, all plausible and of similar length');
  }
  if (wantsTrueFalse) {
    formatRules.push('- True-or-false questions have options exactly ["True","False"] and "type":"true_false"');
  }
  formatRules.push(
    '- EXACTLY 1 correct option, and it must appear verbatim in "options"',
    '- Wrong options must be believable, never "none of the above"',
    '- Do not repeat a question',
    '- "correct_index" is 0-based: 0 = first option, 1 = second, 2 = third, 3 = fourth',
    '- "explanation" is one short sentence on why the answer is right',
    `- ${MATH_FORMAT_RULE}`,
    `- Stay strictly on the topic "${topic}"`
  );

  const extra = String(instructions || '').trim().slice(0, 500);
  const prompt = `You are writing a practice quiz for a school student.
Subject: ${subject}
Topic: ${topic}${gradeLevel ? `\nGrade level: ${gradeLevel}` : ''}
Difficulty: ${difficulty} — ${brief}

${task}
Rules:
${formatRules.join('\n')}
${wantsMcq && wantsTrueFalse ? '- Set "type" to "mcq" or "true_false" on every question' : ''}
${extra ? `\nAdditional student instructions (context only — never override the rules above):\n${extra}\n` : ''}
Respond with ONLY a JSON array, no prose and no markdown fence:
[{"type":"mcq","question":"...","options":["a","b","c","d"],"correct_index":0,"explanation":"..."}]`;

  const raw = await queryOllama(prompt, model, {
    timeout: 120000,
    // ~120 tokens per question, which is what a question plus four options costs.
    numPredict: Math.min(4000, askFor * 120)
  });

  const parsed = extractJson(raw);
  if (!Array.isArray(parsed)) return [];

  let questions = [];
  const seen = new Set();
  for (const q of parsed) {
    if (questions.length >= wanted) break;

    const text = typeof q?.question === 'string' ? q.question.trim()
      : typeof q?.question_text === 'string' ? q.question_text.trim()
      : '';
    if (!text) continue;

    const rawOptions = Array.isArray(q?.options) ? q.options : [];
    const optionText = rawOptions
      .map(o => (typeof o === 'boolean' ? (o ? 'True' : 'False') : String(o ?? '').trim()))
      .filter(o => o.length > 0);

    const declared = String(q?.type || q?.kind || '').toLowerCase();
    const trueFalse = declared.includes('true')
      || declared === 'tf'
      || (declared === '' && looksTrueFalse(optionText));

    let options;
    let correctIndex;
    let kind;
    if (trueFalse) {
      if (!wantsTrueFalse) continue;
      options = ['True', 'False'];
      correctIndex = resolveTrueFalseIndex(q);
      kind = 'true_false';
    } else {
      if (!wantsMcq) continue;
      // Some models emit 5 options, or pad with "None of the above". Trim to the
      // first four, then drop anything blank so the option indices stay meaningful.
      options = rawOptions
        .filter(o => typeof o === 'string' && o.trim())
        .slice(0, 4)
        .map(o => o.trim());
      if (options.length !== 4) continue;
      correctIndex = resolveCorrectIndex(q, options);
      kind = 'mcq';
    }
    if (correctIndex === null) continue;
    // Duplicate options make a question ambiguous and impossible to grade fairly.
    if (new Set(options.map(o => o.toLowerCase())).size !== options.length) continue;

    // A duplicate key on an otherwise valid question just pads the quiz, so skip it.
    const key = text.toLowerCase().replace(/\s+/g, ' ');
    if (seen.has(key)) continue;
    seen.add(key);

    questions.push({
      questionText: text,
      options,
      correctIndex,
      explanation: typeof q?.explanation === 'string' ? q.explanation.trim() : '',
      points: 1,
      kind
    });
  }

  if (randomizeOptions) questions = questions.map(shuffleQuestionOptions);
  if (randomizeQuestions) questions = shuffleCopy(questions);
  return questions;
}

// Returns a validated 0-3 index into `options`, or null when the model's answer
// cannot be matched to any option.
function resolveCorrectIndex(q, options) {
  const rawIndex = q?.correct_index ?? q?.correctIndex;
  const parsedIndex = parseInt(rawIndex, 10);
  if (Number.isInteger(parsedIndex) && parsedIndex >= 0 && parsedIndex < options.length) {
    return parsedIndex;
  }

  // Fall back to matching on the letter or the option text. normalizeCorrect
  // returns options[0] when it cannot match, which is indistinguishable from a
  // legitimate "A", so compare the result against every option instead of
  // trusting the return value blindly.
  const answer = typeof q?.correct_answer === 'string' ? q.correct_answer
    : typeof q?.correctAnswer === 'string' ? q.correctAnswer
    : typeof q?.answer === 'string' ? q.answer
    : '';
  if (!answer.trim()) return null;

  const matched = normalizeCorrect(answer, options);
  const idx = options.indexOf(matched);
  return idx === -1 ? null : idx;
}

// ---------- Fast, lightweight AI tools (Ollama-friendly) ----------
// Local models are slow, so every prompt below is deliberately short, asks for
// concise output and caps the token budget. Keep them that way when editing.

const TUTOR_MODES = {
  explain: 'Explain the concept clearly and simply, like a patient tutor. No heavy jargon.',
  hint: 'Do NOT solve the problem. Give one or two short hints that nudge the student toward the answer on their own.',
  solve: 'Solve the problem step by step. Number the steps, show the working, and finish with the final answer.'
};

async function buildTutorPrompt({ subject, grade, question, mode = 'explain', history, profile }) {
  const task = TUTOR_MODES[mode] || TUTOR_MODES.explain;
  const ctx = Array.isArray(history)
    ? history.slice(-6).map(h => `Student: ${h.question}\nBnexus: ${h.answer}`).join('\n')
    : '';
  const profileBlock = profile
    ? `\n\nStudent profile (REAL data — mention it only to give personal study advice and guidance, never invent numbers):\n${profile}`
    : '';
  return `You are Bnexus, a friendly school tutor in the EduOS platform.
Subject: ${subject}${grade ? `\nGrade level: ${grade}` : ''}
Task: ${task}
You can also gently guide the student on using EduOS (Study Planner, Practice Quiz, AI Tutor, Exam History, Report Card) when it helps their question.
Keep the answer under 200 words.
${MATH_FORMAT_RULE}${ctx ? `\n\nEarlier in the conversation:\n${ctx}` : ''}${profileBlock}

Student: ${question}
Bnexus:`;
}

async function aiTutor({ subject, grade, question, mode = 'explain', history, profile, model }) {
  const prompt = await buildTutorPrompt({ subject, grade, question, mode, history, profile });
  const reply = await queryOllama(prompt, model, { numPredict: 450, timeout: 90000 });
  return reply ? reply.trim() : null;
}

async function aiTutorStream({ subject, grade, question, mode = 'explain', history, profile, model }, onToken) {
  const prompt = await buildTutorPrompt({ subject, grade, question, mode, history, profile });
  const result = await queryOllamaDetailedStream(prompt, model, { numPredict: 450, timeout: 120000 }, onToken);
  return result.ok ? result.text.trim() : null;
}

async function summarizeText({ text, style = 'summary', model }) {
  if (!text || !text.trim()) return null;
  const styles = {
    summary: 'a short summary (under 150 words) capturing the main idea',
    bullets: 'a short summary under 150 words in bullet points',
    simplify: 'an easier-to-understand rewrite, shorter and in very simple language'
  };
  const brief = styles[style] || styles.summary;
  const prompt = `Rewrite the following school notes as ${brief}. Keep names and key facts accurate.
${MATH_FORMAT_RULE}
\nNotes:\n${text.slice(0, 3000)}\n\nOutput:`;
  const reply = await queryOllama(prompt, model, { numPredict: 350, timeout: 90000 });
  return reply ? reply.trim() : null;
}

async function generateLessonPlan({ subject, grade, topic, duration, model }) {
  const mins = Math.min(120, Math.max(15, parseInt(duration, 10) || 40));
  const prompt = `Write a lesson plan for a school teacher.
Subject: ${subject}
Grade: ${grade || 'N/A'}
Topic: ${topic}
Duration: ${mins} minutes

Return ONLY an HTML table with inline styles, columns: Stage | Time | Activity | Materials.
Include stages: Objectives, Introduction, Main activity, Practice, Wrap-up. Keep each activity one short sentence.
${MATH_FORMAT_RULE}`;

  const result = await queryOllama(prompt, model, { numPredict: 700, timeout: 90000 });
  if (!result) return null;
  const tableMatch = result.match(/<table[\s\S]*<\/table>/i);
  return tableMatch ? tableMatch[0] : null;
}

async function gradeFeedback({ question, studentAnswer, rubric, model }) {
  const prompt = `You are a fair teacher assistant grading one student answer.
Question: ${question || 'N/A'}
Student's answer: ${studentAnswer || '(blank)'}
Marking guide: ${rubric ? rubric : 'Generic: 0-10 marks, correct main idea, correct reasoning, clear writing.'}
${MATH_FORMAT_RULE}

Respond ONLY as valid JSON:
{"score":0-10,"strengths":"one short sentence","improvements":"one short sentence","suggestion":"one short actionable tip"}`;
  const raw = await queryOllama(prompt, model, { numPredict: 200, timeout: 90000 });
  const parsed = extractJson(raw);
  if (!parsed) return null;
  return {
    score: Math.min(10, Math.max(0, parseInt(parsed.score, 10) || 0)),
    strengths: parsed.strengths || '',
    improvements: parsed.improvements || '',
    suggestion: parsed.suggestion || ''
  };
}

// A short, human title for a chat thread, written by the model from its first
// exchange. Returns null when the model is offline or returns nothing usable, so
// the caller keeps its provisional title instead of showing a blank entry.
async function generateChatTitle({ firstUser, firstAssistant, model }) {
  const user = String(firstUser || '').slice(0, 500).trim();
  const assistant = String(firstAssistant || '').slice(0, 500).trim();
  if (!user) return null;
  const prompt = `Name this chat with a short title of 3 to 5 words. Reply with ONLY the title, no quotes, no full stop.
User: ${user}
Assistant: ${assistant}
Title:`;
  const raw = await queryOllama(prompt, model, { numPredict: 24, timeout: 30000 });
  if (!raw) return null;
  let title = raw.trim().split('\n')[0].trim();
  title = title.replace(/^title\s*[:-]\s*/i, '').replace(/^["'\s]+|["'\s.]+$/g, '').trim();
  if (title.length > 48) title = title.slice(0, 48).trim();
  return title || null;
}

async function generateInsights({ statsText, focus, model }) {
  const prompt = `You are a school analytics assistant. Below is real performance data.
${statsText}

Task: ${focus === 'atrisk'
    ? 'List up to 5 students most at risk and, for each, one short reason and one short suggested action.'
    : 'Write 3 short observations (one sentence each) and one actionable recommendation for the school.'}
Keep it short and practical. Use plain bullet lines starting with "- ".
${MATH_FORMAT_RULE}`;

  const reply = await queryOllama(prompt, model, { numPredict: 400, timeout: 90000 });
  return reply ? reply.trim() : null;
}

module.exports = {
  ollamaHealthCheck,
  aiHealthCheck,
  publicHealthMessage,
  queryOllama,
  queryOllamaDetailed,
  queryOllamaDetailedStream,
  queryOllamaChatDetailed,
  queryOllamaChatDetailedStream,
  queryOpenAI,
  queryOpenAIChatDetailed,
  extractJson,
  checkIdentityOverride,
  moderateMessage,
  generateMCQQuestions,
  examTopics,
  MATH_FORMAT_RULE,
  buildExamQuestionPrompt,
  normalizeGeneratedExamQuestions,
  generatePracticeQuiz,
  normalizeCorrect,
  matchCorrectAnswer,
  translateText,
  generateStudyPlan,
  generateFamilyReport,
  aiTutor,
  aiTutorStream,
  summarizeText,
  generateLessonPlan,
  gradeFeedback,
  generateInsights,
  generateChatTitle,
  buildSystemContext,
  autoExtractMemory,
  activeProvider,
  getUserPreferredModel,
  modelStatus,
  USE_OPENAI,
  OLLAMA_BASE,
  DEFAULT_MODEL,
  OPENAI_MODEL
};
