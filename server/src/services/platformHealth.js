// Platform health for the owner's System Health page.
//
// This deliberately reports only what it can actually observe. A "health check"
// that answers 'operational' because an env var is set is worse than no check at
// all: it tells the owner a thing works when nobody has ever tested it. So each
// component below either performs a real probe or honestly answers 'unknown'.
//
// Status vocabulary (shared with the client):
//   operational    - probed and working
//   degraded       - reachable but not fully working (e.g. model missing)
//   unavailable    - probed and failing
//   not_configured - feature is switched off / no credentials; not an error
//   unknown        - cannot be determined from the server process

const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const { aiHealthCheck } = require('./ai');
const { isEmailConfigured, emailProvider, verifyMailer } = require('../utils/mailer');
const eventReminders = require('./eventReminders');
const platformAlerts = require('./platformAlerts');

const UPLOADS_DIR = path.join(__dirname, '..', '..', 'uploads');

async function checkDatabase() {
  const readyState = mongoose.connection?.readyState;
  const stateName = { 0: 'disconnected', 1: 'connected', 2: 'connecting', 3: 'disconnecting' }[readyState] || 'unknown';
  if (readyState !== 1) {
    return { status: 'unavailable', message: `MongoDB is ${stateName}.`, details: { state: stateName } };
  }
  try {
    const start = Date.now();
    await mongoose.connection.db.admin().ping();
    return { status: 'operational', message: 'MongoDB responded to ping.', details: { latencyMs: Date.now() - start, state: stateName } };
  } catch (err) {
    return { status: 'unavailable', message: `MongoDB ping failed: ${err.message}`, details: { state: stateName } };
  }
}

async function checkAi() {
  try {
    const health = await aiHealthCheck();
    // The provider reports `online` (reachable) and `hasModel` (the configured
    // model is actually present). Reachable-but-missing-model is degraded, not
    // operational: the AI feature would still fail for a user.
    let status = 'unavailable';
    if (health?.online && health?.hasModel) status = 'operational';
    else if (health?.online) status = 'degraded';
    return {
      status,
      message: health?.message || '',
      details: { provider: health?.provider, model: health?.model, version: health?.version, online: !!health?.online }
    };
  } catch (err) {
    // A refused connection is the normal "Ollama is not running" case, which is
    // an unavailable *component*, not a crashed API.
    return { status: 'unavailable', message: `AI provider unreachable: ${err.message}`, details: {} };
  }
}

function checkStorage() {
  try {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
    fs.accessSync(UPLOADS_DIR, fs.constants.W_OK);
    let free = null;
    try {
      if (fs.statfsSync) {
        const s = fs.statfsSync(UPLOADS_DIR);
        free = Number(s.bavail) * Number(s.bsize);
      }
    } catch { /* statfs is best-effort */ }
    return { status: 'operational', message: 'Upload directory is writable.', details: { path: UPLOADS_DIR, freeBytes: free } };
  } catch (err) {
    return { status: 'unavailable', message: `Upload directory is not writable: ${err.message}`, details: { path: UPLOADS_DIR } };
  }
}

async function checkEmail() {
  const provider = emailProvider();
  if (!isEmailConfigured()) {
    return { status: 'not_configured', message: 'No email provider is configured; email prints to the server console.', details: {} };
  }
  // Configured is NOT the same as working: round-trip the credentials. Bound it
  // so a dead SMTP host or API cannot stall the whole health page.
  const label = provider === 'smtp' ? 'SMTP' : provider === 'resend' ? 'Resend' : 'Brevo';
  const result = await Promise.race([
    verifyMailer().catch((err) => ({ ok: false, reason: err.message })),
    new Promise((resolve) => setTimeout(() => resolve({ ok: false, reason: `${label} verification timed out` }), 8000))
  ]);
  return result.ok
    ? { status: 'operational', message: `${label} credentials verified.`, details: { provider } }
    : { status: 'unavailable', message: `${label} configured but not working: ${result.reason}`, details: { provider } };
}

function checkScheduler() {
  const reminders = eventReminders.status();
  const alerts = platformAlerts.status();
  const details = { ...reminders, platformAlerts: alerts };
  if (!reminders.running) {
    return {
      status: 'unknown',
      message: 'Background job host only runs in a full server process (not during tests).',
      details
    };
  }
  if (reminders.lastError) {
    return { status: 'degraded', message: `Last reminder run failed: ${reminders.lastError}`, details };
  }
  if (alerts.lastError) {
    return { status: 'degraded', message: `Last platform alert scan failed: ${alerts.lastError}`, details };
  }
  return { status: 'operational', message: 'Event reminder and platform alert jobs are running.', details };
}

function checkFrontend() {
  // The API cannot observe the browser build without asking a running client, so
  // it says so rather than guessing.
  return { status: 'unknown', message: 'Reported by the browser; the API cannot probe it directly.', details: {} };
}

const COMPONENTS = [
  { key: 'database', label: 'Database', check: checkDatabase },
  { key: 'ai', label: 'BnexusAI', check: checkAi },
  { key: 'storage', label: 'File Storage', check: checkStorage },
  { key: 'email', label: 'Email Delivery', check: checkEmail },
  { key: 'scheduler', label: 'Background Jobs', check: checkScheduler },
  { key: 'frontend', label: 'Web Application', check: checkFrontend }
];

// database down => the platform is down; anything else => degraded.
function overallFrom(components) {
  const db = components.find((c) => c.key === 'database');
  if (db && db.status === 'unavailable') return 'unavailable';
  const bad = components.some((c) => c.status === 'unavailable' || c.status === 'degraded');
  return bad ? 'degraded' : 'operational';
}

async function platformHealth() {
  const components = [];
  for (const c of COMPONENTS) {
    let result;
    try {
      result = await c.check();
    } catch (err) {
      result = { status: 'unavailable', message: err.message, details: {} };
    }
    components.push({ key: c.key, label: c.label, status: result.status, message: result.message || '', details: result.details || {} });
  }
  return { overall: overallFrom(components), checkedAt: new Date().toISOString(), components };
}

// Read-only description of the AI integration for the Integration Status page.
// No secrets: provider, model and reachability only.
async function integrationStatus() {
  const provider = process.env.OPENAI_API_KEY ? 'openai' : 'ollama';
  let ai = null;
  try {
    ai = await aiHealthCheck();
  } catch {
    ai = null;
  }
  // Report the same probed status System Health uses rather than treating the
  // mere presence of SMTP variables as working delivery.
  const email = await checkEmail();
  return {
    ai: {
      provider,
      model: ai?.model || process.env.OPENAI_MODEL || process.env.OLLAMA_MODEL || '',
      reachable: Boolean(ai?.online),
      hasModel: Boolean(ai?.hasModel),
      version: ai?.version || null,
      message: ai?.message || ''
    },
    email: {
      configured: isEmailConfigured(),
      provider: emailProvider() || null,
      status: email.status,
      message: email.message,
      from: process.env.MAIL_FROM || ''
    },
    database: { engine: 'mongodb' }
  };
}

module.exports = { platformHealth, integrationStatus, COMPONENTS };
