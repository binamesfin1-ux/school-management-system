// ---------------------------------------------------------------------------
// Per-school AI providers.
//
// One interface, three possible sources of inference, resolved per request:
//
//   1. the school's own provider  (an encrypted API key stored on the school)
//   2. the platform provider      (OPENAI_API_KEY, then GEMINI_API_KEY in .env)
//   3. the platform Ollama        (the default fallback for every school)
//
// The school's configuration is deliberately read lazily and cached briefly:
// every AI helper (chat, quiz, tutor, moderation) asks "which provider am I
// using?" several times per request, and a per-school Mongo read on each ask
// would dominate a local-Ollama reply.
//
// Secrets are encrypted at rest with AES-256-GCM. The key material comes from
// AI_KEY_ENCRYPTION_SECRET (preferred) or JWT_SECRET, so a database dump alone
// cannot be used to spend a school's credits. Changing the secret makes existing
// rows undecryptable; that is reported as "key needs re-entry", never silently
// sent to a provider.
// ---------------------------------------------------------------------------

const crypto = require('crypto');
const https = require('https');
const axios = require('axios');
const { AsyncLocalStorage } = require('async_hooks');
const { resolveAiEncryptionSecret } = require('../config/secrets');

// Node's Happy Eyeballs tries every address family and, on networks with a
// broken/unroutable IPv6 leg, can burn the whole connect budget before failing
// with "socket hang up". A shared agent with a short family-attempt timeout keeps
// hosted-provider calls on whichever stack actually answers. AI_FORCE_IPV4 pins
// IPv4 outright for machines where IPv6 is consistently broken.
const FORCE_IPV4 = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.AI_FORCE_IPV4 || '').trim().toLowerCase()
);
const providerHttpsAgent = new https.Agent({
  // The TLS handshake to Google is the dominant cost on some networks (2-9 s
  // here), so reuse healthy sockets. A socket the server closed is detected as
  // a reset and the request is retried by the caller.
  keepAlive: true,
  keepAliveMsecs: 60000,
  maxSockets: 64,
  maxFreeSockets: 16,
  autoSelectFamily: !FORCE_IPV4,
  autoSelectFamilyAttemptTimeout: Number(process.env.AI_FAMILY_ATTEMPT_MS || 300),
  ...(FORCE_IPV4 ? { family: 4 } : {})
});

// The shared fallback is the model shipped with the platform. A school's own
// provider (or a per-user preference) decides anything else; OLLAMA_MODEL is a
// deployment hint for the local generation service, not a per-school override.
const DEFAULT_OLLAMA_MODEL = 'qwen3.5:4b';
const OLLAMA_BASE_URL = process.env.OLLAMA_BASE_URL || 'http://localhost:11434';

// Carries the signed-in school through the async call chain, so existing AI
// helpers do not have to grow a schoolId parameter. Mounted once in index.js.
const aiContext = new AsyncLocalStorage();

function runWithAIContext(context, fn) {
  return aiContext.run(context || {}, fn);
}

function currentAIContext() {
  return aiContext.getStore() || {};
}

function currentSchoolId() {
  return currentAIContext().schoolId || null;
}

// Rendered on the settings screen so a director can pick a provider and know
// which key format to paste. Model lists are suggestions only; the model field
// stays free text so a school can use a model released after this file.
const PROVIDERS = {
  openai: {
    id: 'openai',
    label: 'OpenAI',
    kind: 'openai',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4.1-mini',
    models: ['gpt-4.1-mini', 'gpt-4.1', 'gpt-4o-mini', 'gpt-4o'],
    keyHint: 'sk-…',
    keyUrl: 'https://platform.openai.com/api-keys'
  },
  anthropic: {
    id: 'anthropic',
    label: 'Anthropic Claude',
    kind: 'anthropic',
    defaultBaseUrl: 'https://api.anthropic.com/v1',
    defaultModel: 'claude-sonnet-4-5',
    models: ['claude-sonnet-4-5', 'claude-haiku-4-5', 'claude-opus-4-1'],
    keyHint: 'sk-ant-…',
    keyUrl: 'https://console.anthropic.com/settings/keys'
  },
  google: {
    id: 'google',
    label: 'Google Gemini',
    kind: 'google',
    defaultBaseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    defaultModel: 'gemini-3.8-flash',
    models: [
      'gemini-3.8-flash',
      'gemini-flash-latest',
      'gemini-3.7-flash',
      'gemini-3.6-flash',
      'gemini-pro-latest',
      'gemini-flash-lite-latest'
    ],
    keyHint: 'AIza…',
    keyUrl: 'https://aistudio.google.com/app/apikey'
  },
  deepseek: {
    id: 'deepseek',
    label: 'DeepSeek',
    kind: 'openai',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    models: ['deepseek-chat', 'deepseek-reasoner'],
    keyHint: 'sk-…',
    keyUrl: 'https://platform.deepseek.com/api_keys'
  },
  groq: {
    id: 'groq',
    label: 'Groq',
    kind: 'openai',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    models: ['llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b'],
    keyHint: 'gsk_…',
    keyUrl: 'https://console.groq.com/keys'
  },
  mistral: {
    id: 'mistral',
    label: 'Mistral',
    kind: 'openai',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    models: ['mistral-small-latest', 'mistral-large-latest'],
    keyHint: '…',
    keyUrl: 'https://console.mistral.ai/api-keys'
  },
  openrouter: {
    id: 'openrouter',
    label: 'OpenRouter',
    kind: 'openai',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    models: ['openai/gpt-4o-mini', 'anthropic/claude-sonnet-4.5', 'google/gemini-2.5-flash'],
    keyHint: 'sk-or-…',
    keyUrl: 'https://openrouter.ai/keys'
  },
  xai: {
    id: 'xai',
    label: 'xAI Grok',
    kind: 'openai',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-3-mini',
    models: ['grok-3-mini', 'grok-3', 'grok-4'],
    keyHint: 'xai-…',
    keyUrl: 'https://console.x.ai'
  },
  custom: {
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    kind: 'openai',
    defaultBaseUrl: '',
    defaultModel: '',
    models: [],
    keyHint: 'your key',
    keyUrl: '',
    requiresBaseUrl: true
  }
};

const PROVIDER_IDS = Object.keys(PROVIDERS);

function providerMeta(id) {
  return PROVIDERS[id] || PROVIDERS.custom;
}

// Gemini accepts both "gemini-2.5-flash" and "models/gemini-2.5-flash" in its
// docs, but the adapter builds `.../models/<id>:generateContent`, so the prefix
// would be doubled. Store and send the bare id everywhere.
function normaliseModelId(kind, value) {
  const model = String(value || '').trim();
  return kind === 'google' ? model.replace(/^models\//i, '') : model;
}

// A model picked in the chat dropdown only means something to the provider
// family that owns it: an Ollama tag (qwen3.5:4b) or a Gemini id must never be
// sent to OpenAI, and vice versa. Anything incompatible falls back to the
// provider's configured model instead of failing the request.
function pickedModelFor(kind, requestedModel) {
  const requested = String(requestedModel || '').trim();
  if (!requested || requested.includes(':')) return '';
  const id = normaliseModelId(kind, requested);
  const google = /^(gemini|gemma)[-.]/i.test(id);
  if (kind === 'google') return google ? id : '';
  return google ? '' : id;
}

// Google lists every model a key can see, including embedding, image, TTS,
// video, transcription and task-specific models. Only general text models
// belong in a chat model picker or an automatic text fallback.
const GOOGLE_NON_TEXT = /(?:^|[-/])(embedding|aqa|imagen|veo|lyria|tts|image|transcribe|computer-use|robotics|deep-research|antigravity|banana)(?:$|[-/])/i;
// Flash generations retired for new keys. Google keeps advertising them in
// /models even though generateContent rejects them, so never offer or auto-pick
// them. The runtime retirement set below catches anything else Google retires.
const GOOGLE_LEGACY_FLASH = /^gemini-(?:1(?:\.5)?|2\.0|2\.5)-flash$/i;

function googleChatModels(data) {
  const rows = (data && Array.isArray(data.models)) ? data.models : [];
  return rows
    .filter((m) => {
      const methods = m && m.supportedGenerationMethods;
      // Older/other gateways may omit the field; keep those and rely on the
      // name filter rather than silently returning an empty list.
      if (Array.isArray(methods) && methods.length && !methods.includes('generateContent')) return false;
      const name = String((m && m.name) || '').replace(/^models\//i, '');
      return Boolean(name) && !GOOGLE_NON_TEXT.test(name) && !GOOGLE_LEGACY_FLASH.test(name);
    })
    .map((m) => String(m.name || '').replace(/^models\//i, ''))
    .filter(Boolean);
}

function googleVersion(name) {
  const match = String(name || '').match(/^gemini-(\d+(?:\.\d+)?)-/i);
  return match ? Number(match[1]) : -1;
}

// Choose the best model for a platform Gemini key. The configured model wins
// when the key offers it; otherwise fall back to a stable Flash model so a
// retired/renamed default cannot turn every AI call into a 404. Deprecated
// generations are skipped even when Google still lists them, and models that
// recently failed are ranked last so a fresh one is tried first.
function rankGoogleModels(models, preferred, retired = new Set(), cooling = new Set()) {
  const list = (models || []).map((m) => String(m || '').trim()).filter(Boolean);
  if (!list.length) return [];
  const retiredLower = new Set([...retired].map((m) => String(m).toLowerCase()));
  const coolingLower = new Set([...cooling].map((m) => String(m).toLowerCase()));
  const isRetired = (m) => retiredLower.has(m.toLowerCase()) || GOOGLE_LEGACY_FLASH.test(m);
  const isCooling = (m) => coolingLower.has(m.toLowerCase());
  const usable = list.filter((m) => !isRetired(m));
  const pool = usable.length ? usable : list;

  const isText = (m) => !GOOGLE_NON_TEXT.test(m);
  const stable = (m) => isText(m) && !/preview|exp(?:erimental)?/i.test(m);
  const newestFirst = (rows) => [...rows].sort((a, b) => googleVersion(b) - googleVersion(a));
  const rank = (rows) => {
    const out = [];
    const add = (m) => { if (m && !out.includes(m)) out.push(m); };
    // Every versioned Flash, newest first: if the newest is overloaded the next
    // generation is the natural fallback before an alias or a slower Pro model.
    for (const m of newestFirst(rows.filter((m) => stable(m) && /^gemini-[\d.]+-flash$/i.test(m)))) add(m);
    // `-latest` aliases keep working when Google renames a generation.
    add(rows.find((m) => /^gemini-flash-latest$/i.test(m)));
    for (const m of newestFirst(rows.filter((m) => stable(m) && /^gemini-[\d.]+-pro$/i.test(m)))) add(m);
    for (const m of newestFirst(rows.filter((m) => stable(m) && /^gemini-[\d.]+-flash-lite$/i.test(m)))) add(m);
    add(rows.find((m) => /^gemini-[\w.-]*flash-latest$/i.test(m)));
    add(rows.find((m) => /^gemini-[\w.-]*pro-latest$/i.test(m)));
    for (const m of newestFirst(rows)) if (stable(m) && /gemini/i.test(m)) add(m);
    for (const m of newestFirst(rows)) if (isText(m) && /flash/i.test(m)) add(m);
    for (const m of rows) if (isText(m)) add(m);
    return out;
  };

  const order = [];
  const push = (m) => { if (m && !order.includes(m)) order.push(m); };
  const wanted = normaliseModelId('google', preferred).toLowerCase();
  if (wanted && !isRetired(wanted) && !isCooling(wanted)) {
    push(pool.find((m) => m.toLowerCase() === wanted));
  }
  for (const m of rank(pool.filter((m) => !isCooling(m)))) push(m);
  for (const m of rank(pool.filter(isCooling))) push(m);
  for (const m of pool) push(m);
  return order;
}

function pickGoogleModel(models, preferred, retired = new Set(), cooling = new Set()) {
  return rankGoogleModels(models, preferred, retired, cooling)[0] || '';
}

// Models Google has rejected for this key at runtime. They stay in /models for
// a while, so remember the failure and never pick them again in this process.
const retiredModels = new Map(); // modelCacheKey -> Set(lowercase model)

function retiredModelsFor(resolved) {
  const key = modelCacheKey(resolved);
  let set = retiredModels.get(key);
  if (!set) {
    set = new Set();
    retiredModels.set(key, set);
  }
  return set;
}

function markModelRetired(resolved, model) {
  const name = normaliseModelId(resolved.kind, model).toLowerCase();
  if (name) retiredModelsFor(resolved).add(name);
}

// Hide models Google has already rejected for this key from the dropdown too;
// /models keeps advertising them for a while after generateContent refuses.
function withoutRetired(resolved, models) {
  const retired = retiredModelsFor(resolved);
  if (!retired.size) return models;
  return (models || []).filter((m) => !retired.has(String(m).toLowerCase()));
}

// Transient failures (Google "high demand", rate limits, resets) are not
// permanent: cool the model down for a short while and try a sibling instead.
// The state is per key + endpoint, so one school being rate-limited never moves
// another school off its provider.
const modelCooldowns = new Map(); // modelCacheKey -> Map(lowercase model -> expiry)

// Read at call time so an operator (or a test) can tune it without a restart.
function modelCooldownMs() {
  return Number(process.env.AI_MODEL_COOLDOWN_MS || 2 * 60 * 1000);
}

function markModelCooling(resolved, model, ms = modelCooldownMs()) {
  const name = normaliseModelId(resolved.kind, model).toLowerCase();
  if (!name) return;
  const key = modelCacheKey(resolved);
  let map = modelCooldowns.get(key);
  if (!map) {
    map = new Map();
    modelCooldowns.set(key, map);
  }
  map.set(name, Date.now() + Math.max(1000, Number(ms) || modelCooldownMs()));
}

// Names of the models currently cooling for this key. Expired entries are
// pruned here so the map cannot grow without bound.
function coolingModelsFor(resolved) {
  const map = modelCooldowns.get(modelCacheKey(resolved));
  const active = new Set();
  if (!map) return active;
  const now = Date.now();
  for (const [name, until] of map) {
    if (until > now) active.add(name);
    else map.delete(name);
  }
  return active;
}

// Once a model answers, prefer it for this key. Google can leave a newer Flash
// tag in "high demand" for a while; staying on the tag that just worked keeps
// the app responsive instead of re-probing the busy one on every request.
const lastGoodModels = new Map(); // modelCacheKey -> model name

function rememberGoodModel(resolved, model) {
  const name = normaliseModelId('google', model);
  if (!name) return;
  const key = modelCacheKey(resolved);
  lastGoodModels.set(key, name);
  // A model that just answered is no longer cooling.
  const map = modelCooldowns.get(key);
  if (map) map.delete(name.toLowerCase());
}

function lastGoodModelFor(resolved) {
  return lastGoodModels.get(modelCacheKey(resolved)) || '';
}

// HTTP statuses / socket errors worth retrying on another model.
const GOOGLE_TRANSIENT_STATUS = new Set([408, 429, 500, 502, 503, 504]);
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'ENETDOWN'
]);

function isTransientProviderError(err) {
  const status = err && err.response && err.response.status;
  if (status) return GOOGLE_TRANSIENT_STATUS.has(status);
  const code = String((err && err.code) || '').toUpperCase();
  if (TRANSIENT_NETWORK_CODES.has(code)) return true;
  const message = String((err && err.message) || '').toLowerCase();
  return message.includes('socket hang up')
    || message.includes('high demand')
    || message.includes('temporarily');
}

// A reset/aborted connection is quick and often a one-off, so retrying the same
// model once is worthwhile. A full timeout is not: the retry would just double
// the wait, so another model is tried instead.
function isNetworkReset(err) {
  const code = String((err && err.code) || '').toUpperCase();
  return code === 'ECONNRESET' || code === 'EPIPE' || code === 'EAI_AGAIN'
    || /socket hang up/i.test(String((err && err.message) || ''));
}

// Google's 404 names both the failed model and its replacement:
// "This model models/gemini-2.5-flash is no longer available ... use
// models/gemini-3.8-flash". Follow that recommendation directly.
function googleReplacementModel(detail) {
  const names = [...String(detail || '').matchAll(/models\/([A-Za-z0-9._-]+)/g)]
    .map((m) => m[1]);
  if (names.length < 2) return '';
  const replacement = names[names.length - 1];
  return replacement.toLowerCase() === names[0].toLowerCase() ? '' : replacement;
}

// Listing models costs one round trip, so cache per provider + endpoint + key.
// Discovery can be disabled for tests / air-gapped deployments.
const MODEL_CACHE_MS = Number(process.env.AI_MODEL_CACHE_MS || 5 * 60 * 1000);
const modelCache = new Map();

function modelDiscoveryEnabled() {
  const value = String(process.env.AI_MODEL_DISCOVERY ?? '').trim().toLowerCase();
  return !['0', 'false', 'off', 'no'].includes(value);
}

function modelCacheKey(resolved) {
  // Hash the key rather than keeping it (or a short suffix) in the cache key:
  // two schools can legitimately have keys ending in the same four characters.
  const keyHash = crypto.createHash('sha256')
    .update(String(resolved.apiKey || ''))
    .digest('hex')
    .slice(0, 12);
  return [resolved.kind, resolved.baseUrl, keyHash].join('|');
}

function cachedProviderModels(resolved) {
  const key = modelCacheKey(resolved);
  const hit = modelCache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= MODEL_CACHE_MS) {
    modelCache.delete(key);
    return null;
  }
  return hit.models;
}

function rememberProviderModels(resolved, models) {
  if (!Array.isArray(models) || !models.length) return;
  const key = modelCacheKey(resolved);
  modelCache.set(key, { at: Date.now(), models });
  modelFetchFailures.delete(key);
}

// When /models is unreachable, remember it briefly so every AI call does not
// pay the same timeout before falling back to the published model list.
const MODEL_FETCH_FAILURE_MS = Number(process.env.AI_MODEL_FAILURE_CACHE_MS || 60000);
const modelFetchFailures = new Map(); // modelCacheKey -> { at, error }

function cachedModelFetchError(resolved) {
  const key = modelCacheKey(resolved);
  const hit = modelFetchFailures.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at >= MODEL_FETCH_FAILURE_MS) {
    modelFetchFailures.delete(key);
    return null;
  }
  return hit.error;
}

function rememberModelFetchError(resolved, error) {
  modelFetchFailures.set(modelCacheKey(resolved), { at: Date.now(), error });
}

function resetProviderModelCache() {
  modelCache.clear();
  retiredModels.clear();
  modelCooldowns.clear();
  lastGoodModels.clear();
  modelFetchInFlight.clear();
  modelFetchFailures.clear();
}

function publicProviderCatalog() {
  return PROVIDER_IDS.map((id) => {
    const p = PROVIDERS[id];
    return {
      id: p.id,
      label: p.label,
      kind: p.kind,
      defaultBaseUrl: p.defaultBaseUrl,
      defaultModel: p.defaultModel,
      models: p.models,
      keyHint: p.keyHint,
      keyUrl: p.keyUrl,
      requiresBaseUrl: Boolean(p.requiresBaseUrl)
    };
  });
}

// ---- Secret envelope ------------------------------------------------------

function encryptionKey() {
  const secret = resolveAiEncryptionSecret();
  return crypto.createHash('sha256').update(secret).digest();
}

function encryptSecret(plain) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(String(plain), 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ciphertext.toString('base64')}`;
}

function decryptSecret(envelope) {
  const raw = String(envelope || '');
  if (!raw.startsWith('v1:')) return '';
  try {
    const [, ivB64, tagB64, ciphertextB64] = raw.split(':');
    if (!ivB64 || !tagB64 || ciphertextB64 === undefined) return '';
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryptionKey(), Buffer.from(ivB64, 'base64'));
    decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextB64, 'base64')),
      decipher.final()
    ]).toString('utf8');
  } catch {
    // Wrong/rotated secret, or a corrupted row. Treat as "no key" so the caller
    // falls back to the platform rather than querying with garbage.
    return '';
  }
}

function last4(value) {
  const s = String(value || '').trim();
  return s.length >= 4 ? s.slice(-4) : '';
}

// ---- School setting store -------------------------------------------------

const CACHE_MS = Number(process.env.AI_SETTINGS_CACHE_MS || 20000);
const cache = new Map(); // schoolId -> { at, value }

function invalidateSchoolSetting(schoolId) {
  if (schoolId) cache.delete(String(schoolId));
  else cache.clear();
}

async function getSchoolAISetting(schoolId, { fresh = false } = {}) {
  if (!schoolId) return null;
  const key = String(schoolId);
  const now = Date.now();
  const hit = cache.get(key);
  if (!fresh && hit && now - hit.at < CACHE_MS) return hit.value;

  try {
    const { SchoolAISetting } = require('../models');
    const doc = await SchoolAISetting.findOne({ schoolId: key }).lean();
    cache.set(key, { at: now, value: doc || null });
    return doc || null;
  } catch {
    // A DB hiccup must degrade to the platform fallback, not fail every AI call.
    return null;
  }
}

function baseUrlFor(saved) {
  if (!saved) return '';
  const meta = providerMeta(saved.provider);
  return String(saved.baseUrl || meta.defaultBaseUrl || '').replace(/\/+$/, '');
}

// Turn a stored row into the concrete provider a call can use. Returns null
// when the school has not enabled its own provider or the stored key cannot be
// decrypted (the caller then uses the platform fallback).
function activeSchoolProvider(saved) {
  if (!saved || !saved.enabled) return null;
  const apiKey = decryptSecret(saved.apiKeyEnc);
  if (!apiKey) return null;
  const meta = providerMeta(saved.provider);
  const baseUrl = baseUrlFor(saved);
  if (!baseUrl) return null;
  return {
    source: 'school',
    provider: meta.id,
    kind: meta.kind,
    label: meta.label,
    baseUrl,
    apiKey,
    model: normaliseModelId(meta.kind, saved.model || meta.defaultModel)
  };
}

// The platform-wide provider is chosen from the environment, in this order:
//
//   OPENAI_API_KEY  -> OpenAI-compatible endpoint (existing behaviour)
//   GEMINI_API_KEY  -> Google Gemini (falls back to GOOGLE_API_KEY as an alias)
//   neither         -> local Ollama
//
// A school that configured its own provider never reaches this function.
function globalProvider(requestedModel) {
  if (process.env.OPENAI_API_KEY) {
    const picked = pickedModelFor('openai', requestedModel);
    return {
      source: 'global',
      provider: 'openai',
      kind: 'openai',
      label: 'Platform provider',
      baseUrl: String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, ''),
      apiKey: process.env.OPENAI_API_KEY,
      model: picked || String(process.env.OPENAI_MODEL || 'gpt-4o-mini').trim()
    };
  }

  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (geminiKey) {
    const meta = PROVIDERS.google;
    const requested = normaliseModelId('google', requestedModel);
    const configuredEnv = process.env.GEMINI_MODEL || process.env.GOOGLE_MODEL || '';
    const configured = normaliseModelId('google', configuredEnv || meta.defaultModel);
    // A saved Ollama tag (e.g. "qwen3.5:4b") is meaningless here, but a model
    // the chat picked from the Gemini catalogue is valid and should stick.
    const userPicked = /^(gemini|gemma)[-.]/i.test(requested);
    return {
      source: 'global',
      provider: 'google',
      kind: 'google',
      label: 'Google Gemini (platform provider)',
      baseUrl: String(
        process.env.GEMINI_BASE_URL || process.env.GOOGLE_BASE_URL || meta.defaultBaseUrl
      ).replace(/\/+$/, ''),
      apiKey: geminiKey,
      model: userPicked ? requested : configured,
      // An explicit user pick or GEMINI_MODEL beats the built-in default, but
      // the built-in default should give way to whichever model last worked.
      explicitModel: userPicked ? requested : (configuredEnv ? configured : '')
    };
  }

  return {
    source: 'ollama',
    provider: 'ollama',
    kind: 'ollama',
    label: 'Ollama (platform fallback)',
    baseUrl: OLLAMA_BASE_URL,
    apiKey: '',
    model: String(requestedModel || DEFAULT_OLLAMA_MODEL).trim()
  };
}

// The single entry point used by services/ai.js.
//
//   school provider (if configured + key present)  ->  school
//   OPENAI_API_KEY set in .env                     ->  global (OpenAI)
//   GEMINI_API_KEY set in .env                     ->  global (Gemini)
//   otherwise                                      ->  ollama
//
// A preferred Ollama model chosen by a student is ignored while a school
// provider is active: that tag is meaningless to OpenAI/Anthropic, so using the
// school's configured model is the only correct answer.
async function resolveAIProvider({ schoolId, requestedModel } = {}) {
  const sid = schoolId || currentSchoolId();
  if (sid) {
    const saved = await getSchoolAISetting(sid);
    const school = activeSchoolProvider(saved);
    if (school && school.model) {
      // The school's configured model is the default, but a model the user
      // picked from that provider's catalogue should stick for this request.
      const picked = pickedModelFor(school.kind, requestedModel);
      return applySchoolModel(picked ? { ...school, model: picked } : school);
    }
  }
  return applyPlatformModel(globalProvider(requestedModel));
}

// A platform Gemini key can be older than the configured model (or Google can
// retire a tag). Ask the key which models it actually has and pick a usable one
// instead of letting every request fail with 404. A school that configured its
// own provider keeps its own key, but may still be moved off a model Google has
// rejected or is currently overloaded.
async function applyPlatformModel(resolved) {
  if (!resolved || resolved.kind !== 'google' || !resolved.model) return resolved;
  if (!modelDiscoveryEnabled()) return resolved;

  const retired = retiredModelsFor(resolved);
  const cooling = coolingModelsFor(resolved);
  const wanted = normaliseModelId('google', resolved.model).toLowerCase();
  const knownBad = retired.has(wanted) || cooling.has(wanted) || GOOGLE_LEGACY_FLASH.test(wanted);

  const cached = cachedProviderModels(resolved);
  if (!cached) {
    // Do not make the first chat wait for a catalogue round trip. If the
    // configured model has not failed before, use it now and warm the cache in
    // the background; the chat path can still recover from a 404 on its own.
    if (!knownBad) {
      listProviderModels(resolved).catch(() => {});
      const sticky = lastGoodModelFor(resolved);
      if (sticky && !normaliseModelId('google', resolved.explicitModel || '')) {
        return { ...resolved, model: sticky, configuredModel: resolved.configuredModel || resolved.model };
      }
      return resolved;
    }
  }

  const probe = cached ? { models: cached } : await listProviderModels(resolved);
  // Discovery may be unreachable exactly when a model starts failing. The
  // provider's published models still let us move off the cooled/retired one.
  const models = probe.models.length ? probe.models : PROVIDERS.google.models;
  if (!models.length) return resolved;

  const offered = new Set(models.map((m) => m.toLowerCase()));
  const wantedHealthy = offered.has(wanted) && !retired.has(wanted) && !cooling.has(wanted);
  const explicit = normaliseModelId('google', resolved.explicitModel || '').toLowerCase();
  const explicitHealthy = Boolean(explicit)
    && offered.has(explicit) && !retired.has(explicit) && !cooling.has(explicit);
  if (explicitHealthy) return resolved;

  const lastGood = lastGoodModelFor(resolved);
  const lastGoodKey = lastGood.toLowerCase();
  const lastGoodHealthy = Boolean(lastGood) && offered.has(lastGoodKey)
    && !retired.has(lastGoodKey) && !cooling.has(lastGoodKey);
  const useLastGood = () => ({
    ...resolved,
    model: lastGood,
    configuredModel: resolved.configuredModel || resolved.model
  });

  // Without an explicit choice, stay on the model that last answered instead of
  // retrying the built-in default each time its cooldown expires.
  if (!explicit && wantedHealthy) {
    return lastGoodHealthy && lastGoodKey !== wanted ? useLastGood() : resolved;
  }
  if (lastGoodHealthy) return useLastGood();

  const chosen = pickGoogleModel(models, resolved.model, retired, cooling);
  if (!chosen || chosen === resolved.model) return resolved;
  return { ...resolved, model: chosen, configuredModel: resolved.configuredModel || resolved.model };
}

// Keep the school's own key, but if Google has already rejected its configured
// model (or it is temporarily overloaded), use another model that same key
// offers instead of failing every call.
async function applySchoolModel(school) {
  if (school.kind !== 'google' || !school.model) return school;
  const retired = retiredModelsFor(school);
  const cooling = coolingModelsFor(school);
  const modelKey = school.model.toLowerCase();
  if (!retired.has(modelKey) && !cooling.has(modelKey)) return school;
  if (!modelDiscoveryEnabled()) return school;
  const probe = await listProviderModels(school);
  const models = probe.models.length ? probe.models : PROVIDERS.google.models;
  const chosen = pickGoogleModel(models, school.model, retired, cooling);
  if (!chosen || chosen === school.model) return school;
  return { ...school, model: chosen, configuredModel: school.configuredModel || school.model };
}

// A synchronous snapshot of the provider most recently resolved for this async
// chain. Health checks and long helpers set it; callers that only want a label
// for a database row (e.g. PracticeQuiz.provider) can read it without another
// await.
function rememberResolvedProvider(resolved) {
  const ctx = aiContext.getStore();
  if (ctx && resolved) ctx.resolvedProvider = resolved;
}

function resolvedProviderHint() {
  return currentAIContext().resolvedProvider || null;
}

// ---- HTTP adapters --------------------------------------------------------

function availableModelHint(resolved) {
  if (!resolved) return '';
  const models = withoutRetired(resolved, cachedProviderModels(resolved) || []);
  if (!models.length) return '';
  const sample = models.slice(0, 8);
  return ` Models this key offers: ${sample.join(', ')}${models.length > sample.length ? ', …' : ''}. Pick one in the model dropdown.`;
}

function describeProviderError(err, resolved) {
  const label = resolved?.label || 'AI provider';
  if (err && err.response) {
    const status = err.response.status;
    const body = err.response.data;
    const detail = body && (body.error?.message || body.error || body.message);
    if (status === 401 || status === 403) {
      return `${label} rejected the API key. Check the key and that the account can use this model.`;
    }
    if (status === 404) {
      const detailText = (detail && typeof detail === 'string') ? ` ${detail}` : '';
      return `${label} could not find model '${resolved?.model || ''}'.${detailText}${availableModelHint(resolved)}`;
    }
    if (status === 429) {
      return `${label} rate limit reached. Wait a moment or check the plan/quota.`;
    }
    if (status === 503) {
      const detailText = (detail && typeof detail === 'string') ? ` ${detail}` : '';
      return `${label} is temporarily overloaded (HTTP 503).${detailText} BnexusAI tried the other models this key offers; please try again in a minute.`;
    }
    if (detail && typeof detail === 'string') return detail;
    return `${label} returned HTTP ${status}.`;
  }
  if (err && (err.name === 'CanceledError' || err.name === 'AbortError' || err.code === 'ERR_CANCELED')) {
    return 'The request was cancelled.';
  }
  if (err && err.code === 'ECONNABORTED') {
    return `${label} took too long to respond. The connection works, but the provider was slow; try again in a moment or pick another model.`;
  }
  if (err && err.code === 'ECONNREFUSED') return `Could not reach ${label} at ${resolved?.baseUrl || ''}.`;
  if (err && (err.code === 'ECONNRESET' || /socket hang up/i.test(String(err.message || '')))) {
    return `The connection to ${label} was reset before it answered. Check the internet connection or proxy, then try again.`;
  }
  if (err && (err.code === 'ETIMEDOUT' || err.code === 'EAI_AGAIN' || err.code === 'ENETDOWN')) {
    return `Could not reach ${label} — the network timed out. Check the internet connection, then try again.`;
  }
  return (err && err.message) ? err.message : 'Unknown AI provider error.';
}

function buildAuthHeaders(resolved) {
  const headers = { 'Content-Type': 'application/json' };
  if (resolved.kind === 'anthropic') {
    headers['x-api-key'] = resolved.apiKey;
    headers['anthropic-version'] = '2023-06-01';
  } else if (resolved.kind === 'google') {
    headers['x-goog-api-key'] = resolved.apiKey;
  } else {
    headers.Authorization = `Bearer ${resolved.apiKey}`;
  }
  return headers;
}

function splitSystem(messages) {
  const list = Array.isArray(messages) ? messages : [];
  const system = list
    .filter((m) => m && m.role === 'system')
    .map((m) => String(m.content || ''))
    .filter(Boolean)
    .join('\n\n');
  const rest = list
    .filter((m) => m && m.role !== 'system')
    .map((m) => ({
      role: m.role === 'assistant' ? 'assistant' : 'user',
      content: String(m.content || '')
    }));
  if (!rest.length) rest.push({ role: 'user', content: '' });
  return { system, messages: rest };
}

function googlePayload(messages, opts) {
  const { system, messages: rest } = splitSystem(messages);
  const contents = rest.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }]
  }));
  const payload = {
    contents,
    generationConfig: {
      temperature: opts.temperature ?? 0.7,
      // Gemini 2.5+ counts thinking tokens against maxOutputTokens, so a budget
      // sized for the visible answer alone can be eaten by reasoning and return
      // an empty candidate. Keep a floor that leaves room for both.
      maxOutputTokens: Math.max(Number(opts.maxTokens) || 600, 2048)
    }
  };
  if (system) payload.systemInstruction = { parts: [{ text: system }] };
  return payload;
}

function readOpenAIText(data) {
  const choice = data && data.choices && data.choices[0];
  const content = choice && choice.message && choice.message.content;
  return typeof content === 'string' ? content : '';
}

function readAnthropicText(data) {
  const blocks = (data && Array.isArray(data.content)) ? data.content : [];
  return blocks
    .filter((b) => b && b.type === 'text')
    .map((b) => b.text)
    .join('')
    .trim();
}

function readGoogleText(data) {
  const candidate = data && data.candidates && data.candidates[0];
  const parts = candidate && candidate.content && candidate.content.parts;
  if (!Array.isArray(parts)) return '';
  return parts.map((p) => (p && p.text) || '').join('').trim();
}

async function googleGenerate(resolved, messages, opts = {}) {
  try {
    const res = await axios.post(
      `${resolved.baseUrl}/models/${encodeURIComponent(resolved.model)}:generateContent`,
      googlePayload(messages, { maxTokens: opts.maxTokens || 600, temperature: opts.temperature }),
      {
        headers: buildAuthHeaders(resolved),
        timeout: opts.timeout || 90000,
        signal: opts.signal,
        httpsAgent: providerHttpsAgent
      }
    );
    const text = readGoogleText(res.data);
    const finishReason = res.data?.candidates?.[0]?.finishReason || '';
    const emptyError = finishReason === 'MAX_TOKENS'
      ? 'The provider hit its output token limit before writing an answer (thinking tokens count against it).'
      : 'The provider returned an empty response.';
    return {
      ok: Boolean(text), text, error: text ? '' : emptyError,
      provider: resolved.provider, source: resolved.source, model: resolved.model
    };
  } catch (err) {
    // Remember which model actually failed so the final message does not blame
    // the configured one after a fallback attempt.
    if (err && !err.aiModel) err.aiModel = resolved.model;
    throw err;
  }
}

// Models to try for one Gemini request: the one that just failed is skipped,
// then the last model that worked for this key, then the catalogue ranked by
// preference with cooled-down tags last.
async function googleCandidatesFor(resolved) {
  const names = [];
  const seen = new Set();
  const push = (model) => {
    const name = normaliseModelId('google', model);
    const key = name.toLowerCase();
    if (!name || seen.has(key)) return;
    seen.add(key);
    names.push(name);
  };

  push(resolved.model);
  push(lastGoodModelFor(resolved));

  if (!modelDiscoveryEnabled()) return names;
  // Never make a failed request wait on a catalogue round trip. On a slow link
  // /models can take tens of seconds, and that delay used to land on top of the
  // model timeout before the first fallback was even tried. Use the cache when
  // it has something, otherwise the provider's published list, and refresh the
  // cache in the background for next time.
  let models = cachedProviderModels(resolved);
  if (!models || !models.length) {
    listProviderModels(resolved).catch(() => {});
    models = PROVIDERS.google.models;
  }
  // If the catalogue endpoint is unreachable right when a model fails, still
  // try the models the provider is known to publish instead of giving up.
  if (!models || !models.length) models = PROVIDERS.google.models;
  const ranked = rankGoogleModels(
    models,
    resolved.model,
    retiredModelsFor(resolved),
    coolingModelsFor(resolved)
  );
  for (const model of ranked) push(model);
  return names;
}

const GOOGLE_MAX_ATTEMPTS = Number(process.env.AI_MODEL_ATTEMPTS || 4);
const HEDGE_MODELS = Math.max(1, Number(process.env.AI_MODEL_HEDGE_MODELS || 2));
const HEDGE_ENABLED = !['0', 'false', 'off', 'no'].includes(
  String(process.env.AI_MODEL_HEDGE ?? '').trim().toLowerCase()
);
const DEBUG_PROVIDER = ['1', 'true', 'yes', 'on'].includes(
  String(process.env.AI_DEBUG_PROVIDER || '').trim().toLowerCase()
);

function debugProvider(...args) {
  if (DEBUG_PROVIDER) console.log('[aiProviders]', ...args);
}

// Ask several models at once and keep the first usable answer. Used only after
// a model has already timed out, so a slow tag cannot eat the whole budget
// while a sibling would have answered quickly.
async function googleRace(providers, messages, opts = {}) {
  const controllers = [];
  const parent = opts.signal;
  const tasks = providers.map((p) => {
    const controller = new AbortController();
    controllers.push(controller);
    if (parent) {
      if (parent.aborted) controller.abort();
      else parent.addEventListener('abort', () => controller.abort(), { once: true });
    }
    return googleGenerate(p, messages, { ...opts, signal: controller.signal }).then(
      (result) => {
        if (result.ok) return result;
        const empty = new Error(result.error || 'The provider returned an empty response.');
        empty.emptyResult = result;
        throw empty;
      },
      (err) => {
        const status = err && err.response && err.response.status;
        if (status === 404) markModelRetired(p, p.model);
        else if (isTransientProviderError(err)) markModelCooling(p, p.model);
        throw err;
      }
    );
  });

  try {
    return await Promise.any(tasks);
  } catch (agg) {
    const errors = (agg && agg.errors) || [];
    const empty = errors.find((e) => e && e.emptyResult);
    if (empty) return empty.emptyResult;
    const useful = errors.find((e) => e && (e.response || e.aiModel)) || errors[0];
    return {
      ok: false,
      text: '',
      error: describeProviderError(useful, providers[0]),
      provider: providers[0].provider,
      source: providers[0].source,
      model: (useful && useful.aiModel) || providers[0].model
    };
  } finally {
    for (const controller of controllers) controller.abort();
  }
}

// One Gemini request can fail for reasons that have nothing to do with the
// prompt: a model can be retired (404), overloaded (503) or the connection can
// be reset. Try a small, deadline-bounded set of alternatives and remember the
// model that answered, instead of surfacing the first failure.
async function googleChatWithFallback(resolved, messages, opts = {}) {
  const requestedTimeout = opts.timeout || 90000;
  const smallRequest = (opts.maxTokens || 600) <= 900;
  // Short prompts should not keep the user waiting for the full generation
  // budget. Long generations keep the caller's own limit.
  const smallDeadline = Number(process.env.AI_SMALL_REQUEST_DEADLINE_MS || 40000);
  const totalTimeout = smallRequest ? Math.min(requestedTimeout, smallDeadline) : requestedTimeout;
  const deadline = Date.now() + totalTimeout;
  const configuredAttempt = Number(process.env.AI_MODEL_ATTEMPT_TIMEOUT_MS || 0);
  const perAttempt = Math.max(4000, configuredAttempt || (smallRequest ? 20000 : requestedTimeout));
  let attemptCap = perAttempt;

  let current = resolved;
  let candidates = null;
  let lastResult = null;
  let lastErr = null;
  let retriedSameModel = false;
  let hedged = false;
  const tried = new Set();

  for (let attempt = 0; attempt < GOOGLE_MAX_ATTEMPTS; attempt += 1) {
    const modelKey = String(current.model || '').toLowerCase();
    if (!modelKey || tried.has(modelKey)) break;
    tried.add(modelKey);

    const remaining = deadline - Date.now();
    if (remaining < 1500) {
      debugProvider('deadline reached', `${remaining}ms left`);
      break;
    }
    const attemptTimeout = Math.max(1500, Math.min(attemptCap, remaining));
    debugProvider('attempt', attempt + 1, current.model, `${attemptTimeout}ms`);

    try {
      const result = await googleGenerate(current, messages, { ...opts, timeout: attemptTimeout });
      if (result.ok) {
        debugProvider('ok', current.model, `${Date.now() - (deadline - totalTimeout)}ms`);
        rememberGoodModel(current, current.model);
        return result;
      }
      debugProvider('empty', current.model, result.error);
      // An empty answer is not a network failure, but another model can still
      // answer when the first spent its budget on thinking tokens.
      lastResult = result;
      lastErr = null;
    } catch (err) {
      lastErr = err;
      const status = err && err.response && err.response.status;
      debugProvider('failed', current.model, status || err.code || err.name, String(err.message || '').slice(0, 120));
      if (status === 404) {
        // A key can outlive the model name in .env. Remember the rejection,
        // follow Google's own replacement recommendation when it gives one,
        // otherwise fall through to another model the key offers.
        const body = err.response.data;
        const detailRaw = body && (body.error?.message || body.error || body.message);
        const detail = typeof detailRaw === 'string' ? detailRaw : '';
        const replacement = googleReplacementModel(detail);
        markModelRetired(current, current.model);
        if (replacement && !tried.has(replacement.toLowerCase())) {
          current = {
            ...resolved,
            model: replacement,
            configuredModel: resolved.configuredModel || resolved.model
          };
          continue;
        }
      } else if (!isTransientProviderError(err)) {
        // Bad key, bad request, blocked prompt: retrying another model would
        // only hide the real cause.
        throw err;
      } else {
        markModelCooling(current, current.model);
      }
    }

    // A timeout is the worst case: rather than spend the remaining budget on
    // one slow model after another, ask the next models in parallel and keep
    // the first answer.
    if (HEDGE_ENABLED && !hedged && lastErr && lastErr.code === 'ECONNABORTED') {
      const remaining = deadline - Date.now();
      if (remaining > 2500) {
        if (!candidates) {
          candidates = await googleCandidatesFor(resolved);
          debugProvider('candidates', candidates.join(', ') || '(none)');
        }
        const alternatives = candidates
          .filter((m) => !tried.has(m.toLowerCase()))
          .slice(0, HEDGE_MODELS)
          .map((m) => ({
            ...resolved,
            model: m,
            configuredModel: resolved.configuredModel || resolved.model
          }));
        if (alternatives.length) {
          hedged = true;
          for (const alt of alternatives) tried.add(alt.model.toLowerCase());
          const raceTimeout = Math.max(2000, Math.min(perAttempt, remaining));
          debugProvider('hedge', alternatives.map((a) => a.model).join(', '), `${raceTimeout}ms`);
          const raced = await googleRace(alternatives, messages, { ...opts, timeout: raceTimeout });
          if (raced.ok) {
            debugProvider('hedge ok', raced.model);
            rememberGoodModel(resolved, raced.model);
            return raced;
          }
          lastResult = raced;
          lastErr = null;
          break;
        }
      }
    }

    if (!candidates) {
      // A 404 means the model name itself is gone, so the catalogue is the only
      // way to learn its replacement: pay for that fetch here. Other failures
      // (503, reset, timeout) fall back through the published list immediately,
      // so a slow /models call cannot add its own timeout to an already failing
      // request.
      const goneModel = Boolean(lastErr && lastErr.response && lastErr.response.status === 404);
      if (goneModel) {
        await listProviderModels(resolved, { force: true }).catch(() => ({ models: [] }));
      }
      candidates = await googleCandidatesFor(resolved);
      debugProvider('candidates', candidates.join(', ') || '(none)');
    }
    const next = candidates.find((m) => !tried.has(m.toLowerCase()));
    if (!next) {
      debugProvider('no next model; last', lastErr && (lastErr.code || lastErr.message));
      // A quick connection reset can hit every model equally; retry the same
      // model once with a shorter cap. A timeout is not retried this way.
      if (lastErr && isNetworkReset(lastErr) && !retriedSameModel) {
        retriedSameModel = true;
        attemptCap = Math.min(perAttempt, 15000);
        tried.delete(modelKey);
        continue;
      }
      break;
    }
    current = {
      ...resolved,
      model: next,
      configuredModel: resolved.configuredModel || resolved.model
    };
  }

  if (lastResult) return lastResult;
  if (lastErr) throw lastErr;
  return {
    ok: false,
    text: '',
    error: 'No Gemini model was available for this request. Please try again in a moment.',
    provider: resolved.provider,
    source: resolved.source,
    model: resolved.model
  };
}

async function chatComplete(resolved, messages, opts = {}) {
  const timeout = opts.timeout || 90000;
  const maxTokens = opts.maxTokens || 600;
  try {
    if (resolved.kind === 'anthropic') {
      const { system, messages: rest } = splitSystem(messages);
      const body = {
        model: resolved.model,
        messages: rest,
        max_tokens: maxTokens,
        temperature: opts.temperature ?? 0.7
      };
      if (system) body.system = system;
      const res = await axios.post(`${resolved.baseUrl}/messages`, body, {
        headers: buildAuthHeaders(resolved),
        timeout,
        signal: opts.signal,
        httpsAgent: providerHttpsAgent
      });
      const text = readAnthropicText(res.data);
      return {
        ok: Boolean(text), text, error: text ? '' : 'The provider returned an empty response.',
        provider: resolved.provider, source: resolved.source, model: resolved.model
      };
    }

    if (resolved.kind === 'google') {
      return await googleChatWithFallback(resolved, messages, {
        timeout, maxTokens, temperature: opts.temperature, signal: opts.signal
      });
    }

    const res = await axios.post(`${resolved.baseUrl}/chat/completions`, {
      model: resolved.model,
      messages,
      temperature: opts.temperature ?? 0.7,
      max_tokens: maxTokens
    }, {
      headers: buildAuthHeaders(resolved),
      timeout,
      signal: opts.signal,
      httpsAgent: providerHttpsAgent
    });
    const text = readOpenAIText(res.data);
    return {
      ok: Boolean(text), text, error: text ? '' : 'The provider returned an empty response.',
      provider: resolved.provider, source: resolved.source, model: resolved.model
    };
  } catch (err) {
    const failedModel = (err && err.aiModel) || resolved.model;
    return {
      ok: false,
      text: '',
      error: describeProviderError(err, { ...resolved, model: failedModel }),
      provider: resolved.provider,
      source: resolved.source,
      model: failedModel
    };
  }
}

// Streaming for OpenAI-compatible providers. Anthropic/Google replies are
// fetched one-shot and delivered in a single token burst: their streaming
// protocols differ enough that pretending otherwise would add risk without
// changing the user-visible result much on the fast hosted APIs.
async function chatCompleteStream(resolved, messages, opts = {}, onToken) {
  if (resolved.kind !== 'openai') {
    const result = await chatComplete(resolved, messages, opts);
    if (result.ok && typeof onToken === 'function') onToken(result.text);
    return result;
  }

  const timeout = opts.timeout || 240000;
  const maxTokens = opts.maxTokens || 600;
  const controller = new AbortController();
  const watchdog = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(`${resolved.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: buildAuthHeaders(resolved),
      signal: controller.signal,
      body: JSON.stringify({
        model: resolved.model,
        messages,
        temperature: opts.temperature ?? 0.7,
        max_tokens: maxTokens,
        stream: true
      })
    });
    if (!res.ok || !res.body) {
      const body = await res.text().catch(() => '');
      const err = new Error(`HTTP ${res.status}`);
      err.response = { status: res.status, data: { error: body || undefined } };
      return {
        ok: false, text: '', error: describeProviderError(err, resolved),
        provider: resolved.provider, source: resolved.source, model: resolved.model
      };
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let full = '';
    let buffer = '';
    let done = false;
    while (!done) {
      const chunk = await reader.read();
      if (chunk.done) break;
      buffer += decoder.decode(chunk.value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, nl).trim();
        buffer = buffer.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const data = line.slice(5).trim();
        if (!data || data === '[DONE]') {
          if (data === '[DONE]') done = true;
          continue;
        }
        let parsed;
        try { parsed = JSON.parse(data); } catch { continue; }
        const choice = parsed.choices && parsed.choices[0];
        const token = (choice && (choice.delta?.content || choice.text)) || '';
        if (token) {
          full += token;
          if (typeof onToken === 'function') onToken(token);
        }
      }
    }
    if (!full) {
      return {
        ok: false, text: '', error: 'The provider returned an empty response.',
        provider: resolved.provider, source: resolved.source, model: resolved.model
      };
    }
    return {
      ok: true, text: full.trim(), error: '',
      provider: resolved.provider, source: resolved.source, model: resolved.model
    };
  } catch (err) {
    const message = err && err.name === 'AbortError'
      ? `${resolved.label} took too long to respond.`
      : describeProviderError(err, resolved);
    return {
      ok: false, text: '', error: message,
      provider: resolved.provider, source: resolved.source, model: resolved.model
    };
  } finally {
    clearTimeout(watchdog);
  }
}

async function promptComplete(resolved, prompt, opts = {}) {
  return chatComplete(resolved, [{ role: 'user', content: String(prompt || '') }], opts);
}

async function promptCompleteStream(resolved, prompt, opts = {}, onToken) {
  return chatCompleteStream(resolved, [{ role: 'user', content: String(prompt || '') }], opts, onToken);
}

// ---- Health probe ---------------------------------------------------------

function modelListFrom(data, kind) {
  if (kind === 'google') {
    return ((data && data.models) || [])
      .map((m) => String(m.name || '').replace(/^models\//, ''))
      .filter(Boolean);
  }
  if (kind === 'anthropic') {
    return ((data && data.data) || []).map((m) => m.id).filter(Boolean);
  }
  return ((data && data.data) || []).map((m) => m.id).filter(Boolean);
}

// List the models a hosted provider offers. The result is cached, because the
// model dropdown, the health probe and every resolution ask for it. A listing
// endpoint that simply is not implemented (404/405) is not an outage.
const modelFetchInFlight = new Map(); // modelCacheKey -> Promise<result>

async function fetchProviderModels(resolved, timeout) {
  try {
    // Google pages its catalogue (50 by default) and the newest models sit on
    // the second page. Ask for a page that covers them in one round trip; the
    // result is cached, so this cost is paid at most once per cooldown.
    const listUrl = resolved.kind === 'google'
      ? `${resolved.baseUrl}/models?pageSize=200`
      : `${resolved.baseUrl}/models`;
    const res = await axios.get(listUrl, {
      headers: buildAuthHeaders(resolved),
      timeout,
      httpsAgent: providerHttpsAgent
    });
    const raw = resolved.kind === 'google'
      ? googleChatModels(res.data)
      : modelListFrom(res.data, resolved.kind);
    // De-duplicate case-insensitively but keep the provider's ordering.
    const seen = new Set();
    const models = [];
    for (const item of raw) {
      const name = String(item || '').trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      models.push(name);
    }
    rememberProviderModels(resolved, models);
    const offered = withoutRetired(resolved, models);
    return {
      online: true,
      models: offered.length ? offered : (resolved.model ? [resolved.model] : []),
      error: ''
    };
  } catch (err) {
    const status = err && err.response && err.response.status;
    // Some compatible gateways do not expose /models. That is not a bad key.
    if (status === 404 || status === 405) {
      return { online: true, models: resolved.model ? [resolved.model] : [], error: '' };
    }
    const error = describeProviderError(err, resolved);
    rememberModelFetchError(resolved, error);
    return { online: false, models: [], error };
  }
}

async function listProviderModels(resolved, { timeout = 12000, force = false } = {}) {
  if (!resolved || resolved.kind === 'ollama') {
    return { online: false, models: [], error: 'No remote provider configured.' };
  }
  if (!modelDiscoveryEnabled()) {
    return { online: true, models: resolved.model ? [resolved.model] : [], error: '' };
  }
  const cached = force ? null : cachedProviderModels(resolved);
  if (cached) return { online: true, models: withoutRetired(resolved, cached), error: '' };
  const recentFailure = cachedModelFetchError(resolved);
  if (recentFailure !== null) return { online: false, models: [], error: recentFailure };

  // One catalogue call at a time per key: the first chat warms the cache in the
  // background while the status card asks for the same list.
  const cacheKey = modelCacheKey(resolved);
  const pending = modelFetchInFlight.get(cacheKey);
  if (pending) return pending;

  const task = fetchProviderModels(resolved, timeout);
  modelFetchInFlight.set(cacheKey, task);
  try {
    return await task;
  } finally {
    modelFetchInFlight.delete(cacheKey);
  }
}

async function probeProvider(resolved, opts = {}) {
  return listProviderModels(resolved, opts);
}

// ---- Connection test (used by the settings screen) ------------------------

async function testProvider(resolved) {
  const started = Date.now();
  const result = await chatComplete(
    resolved,
    [{ role: 'user', content: 'Reply with the single word: OK' }],
    { maxTokens: 64, timeout: 30000, temperature: 0 }
  );
  // Reasoning models (DeepSeek reasoner, gpt-oss, Gemini 2.5 Pro) can spend the
  // whole tiny budget thinking and return no visible text even though the key
  // and model are fine. A successful model listing says the credentials work.
  if (!result.ok && /empty response|token limit/i.test(result.error || '')) {
    const probe = await probeProvider(resolved);
    if (probe.online) {
      return {
        ok: true,
        message: `${resolved.label} accepted the key, but the model returned no text for the test prompt. Reasoning models can need a larger output budget.`,
        latencyMs: Date.now() - started,
        model: resolved.model,
        provider: resolved.provider,
        sample: ''
      };
    }
  }
  const usedModel = result.model || resolved.model;
  const fallbackNote = result.ok && usedModel !== resolved.model
    ? ` The configured model '${resolved.model}' did not answer, so '${usedModel}' was used.`
    : '';
  return {
    ok: result.ok,
    message: result.ok
      ? `${resolved.label} answered with ${usedModel}.${fallbackNote}`
      : result.error,
    latencyMs: Date.now() - started,
    model: usedModel,
    provider: resolved.provider,
    sample: result.ok ? String(result.text).trim().slice(0, 200) : ''
  };
}

module.exports = {
  PROVIDERS,
  PROVIDER_IDS,
  DEFAULT_OLLAMA_MODEL,
  OLLAMA_BASE_URL,
  providerMeta,
  publicProviderCatalog,
  pickedModelFor,
  encryptSecret,
  decryptSecret,
  last4,
  getSchoolAISetting,
  invalidateSchoolSetting,
  activeSchoolProvider,
  baseUrlFor,
  platformProvider: globalProvider,
  resolveAIProvider,
  rememberResolvedProvider,
  resolvedProviderHint,
  runWithAIContext,
  currentAIContext,
  currentSchoolId,
  chatComplete,
  chatCompleteStream,
  promptComplete,
  promptCompleteStream,
  probeProvider,
  listProviderModels,
  cachedProviderModels,
  resetProviderModelCache,
  testProvider,
  describeProviderError
};
