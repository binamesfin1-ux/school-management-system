// Platform alerts: derive, decorate with the owner's own actions, and announce
// genuinely new critical ones by email.
//
// The alert list is never stored. Every read recomputes it from things the
// server can actually observe — live health probes, unresolved incidents, and
// schools with no director — so nothing on the console can drift from reality.
// What *is* stored (PlatformAlertState) is only the owner's response: whether
// they acknowledged or snoozed an alert, and whether they were emailed about it.

const {
  PlatformAlertState, PlatformIncident, School, SuperAdmin
} = require('../models');
const { sendEmail } = require('../utils/mailer');

const ALERT_RANK = { critical: 0, warning: 1, info: 2 };

// Build the alert list from the platform's own signals. Severity mapping:
// a service that is down is critical, a degraded one warns, an open incident
// inherits its own severity, and unmanaged schools warn until every school has
// an accountable director.
function deriveAlerts({ health, incidents = [], unmanaged = 0, unmanagedDetectedAt = null }) {
  const alerts = [];
  const checkedAt = health?.checkedAt || null;

  for (const c of health?.components || []) {
    if (c.status === 'unavailable') {
      alerts.push({
        key: `health:${c.key}`, severity: 'critical', kind: 'service',
        message: `${c.label} is unavailable`, detail: c.message || '',
        resource: c.label, to: '/superadmin/health', detectedAt: checkedAt,
        component: c.key
      });
    } else if (c.status === 'degraded') {
      alerts.push({
        key: `health:${c.key}`, severity: 'warning', kind: 'service',
        message: `${c.label} is degraded`, detail: c.message || '',
        resource: c.label, to: '/superadmin/health', detectedAt: checkedAt,
        component: c.key
      });
    }
  }

  for (const i of incidents || []) {
    const severity = i.severity === 'critical' || i.severity === 'major'
      ? 'critical'
      : i.severity === 'minor' ? 'warning' : 'info';
    alerts.push({
      key: `incident:${i._id}`, severity, kind: 'incident',
      message: i.title, detail: i.details || '',
      resource: i.component || 'platform', to: '/superadmin/incidents',
      detectedAt: i.createdAt, component: i.component || 'other'
    });
  }

  if (unmanaged > 0) {
    alerts.push({
      key: 'unmanaged-directors', severity: 'warning', kind: 'assignment',
      message: `${unmanaged} ${unmanaged === 1 ? 'school has' : 'schools have'} no assigned Director`,
      detail: 'Assign a Director so each school has an accountable owner.',
      resource: 'Director assignment', to: '/superadmin/directors',
      detectedAt: unmanagedDetectedAt, component: 'other'
    });
  }

  alerts.sort((a, b) => (ALERT_RANK[a.severity] ?? 3) - (ALERT_RANK[b.severity] ?? 3));
  return alerts;
}

// Attach acknowledged/snoozed/notified state, and report how many alerts still
// need attention. A snooze that has expired is treated as absent, so the alert
// resurfaces exactly when the owner asked it to.
async function withState(alerts) {
  if (!alerts.length) {
    return { alerts: [], counts: { active: 0, acknowledged: 0, snoozed: 0 } };
  }
  const rows = await PlatformAlertState.find({ key: { $in: alerts.map((a) => a.key) } }).lean();
  const byKey = Object.fromEntries(rows.map((r) => [r.key, r]));
  const now = Date.now();

  const decorated = alerts.map((a) => {
    const s = byKey[a.key];
    const snoozedUntil = s?.snoozedUntil ? new Date(s.snoozedUntil) : null;
    const snoozed = Boolean(snoozedUntil && snoozedUntil.getTime() > now);
    const acknowledged = Boolean(s?.acknowledgedAt) && !snoozed;
    return {
      ...a,
      acknowledged,
      acknowledgedAt: s?.acknowledgedAt || null,
      acknowledgedBy: s?.acknowledgedBy || '',
      snoozed,
      snoozedUntil,
      notifiedAt: s?.notifiedAt || null
    };
  });

  // Attention order: unacknowledged and unsnoozed first, then acknowledged,
  // then snoozed; ties keep the severity ordering from deriveAlerts.
  const weight = (a) => (a.snoozed ? 2 : a.acknowledged ? 1 : 0);
  decorated.sort((a, b) => weight(a) - weight(b));

  return {
    alerts: decorated,
    counts: {
      active: decorated.filter((a) => !a.snoozed && !a.acknowledged).length,
      acknowledged: decorated.filter((a) => a.acknowledged).length,
      snoozed: decorated.filter((a) => a.snoozed).length
    }
  };
}

async function upsert(key, patch, by) {
  const now = new Date();
  await PlatformAlertState.findOneAndUpdate(
    { key },
    { $set: { ...patch, updatedAt: now }, $setOnInsert: { key } },
    { upsert: true }
  );
  return { key, by, ...patch };
}

// "I have seen this." Keeps the alert in the list but out of the attention
// count, so acknowledging a persistent outage does not hide it.
async function acknowledge(key, by) {
  return upsert(key, { acknowledgedAt: new Date(), acknowledgedBy: by || '' }, by);
}

async function unacknowledge(key) {
  await PlatformAlertState.updateOne({ key }, { $set: { acknowledgedAt: null, acknowledgedBy: '', updatedAt: new Date() } });
}

// Quiet period: the alert stays visible but is not counted, and is not emailed,
// until the snooze expires. `until` is an absolute date.
async function snooze(key, until, by) {
  const at = until instanceof Date ? until : new Date(until);
  if (Number.isNaN(at.getTime())) throw new Error('Invalid snooze time');
  return upsert(key, { snoozedUntil: at, snoozedBy: by || '' }, by);
}

// Full reset for one alert: forget the acknowledgement, the snooze and the
// "already emailed" marker, so a recurrence can notify again.
async function clear(key) {
  await PlatformAlertState.updateOne(
    { key },
    { $set: { acknowledgedAt: null, acknowledgedBy: '', snoozedUntil: null, snoozedBy: '', notifiedAt: null, notifiedSeverity: '', updatedAt: new Date() } }
  );
}

// Email the owners about critical alerts they have not yet been told about.
// `send` is injectable so the behaviour is testable without real SMTP.
async function notifyCritical(alerts, { send = sendEmail } = {}) {
  const critical = alerts.filter((a) => a.severity === 'critical' && !a.snoozed && !a.notifiedAt);
  if (!critical.length) return { notified: 0, recipients: 0 };

  const owners = await SuperAdmin.find({ email: { $ne: '' } }).select('email fullName').lean();
  if (!owners.length) return { notified: 0, recipients: 0 };

  const lines = critical.map((a) => `- ${a.message}${a.detail ? ` (${a.detail})` : ''}`).join('\n');
  const subject = `[EduOS] ${critical.length} critical platform alert${critical.length === 1 ? '' : 's'}`;
  const text = `The platform owner console has detected critical conditions:

${lines}

Open the console: ${(process.env.APP_URL || 'http://localhost:8080')}/superadmin/dashboard

You are receiving this because this account owns the EduOS platform.`;

  let notified = 0;
  for (const a of critical) {
    // Claim before sending so two overlapping scans cannot double-notify.
    const now = new Date();
    const existing = await PlatformAlertState.findOne({ key: a.key }).lean();
    if (existing?.notifiedAt) continue;
    await PlatformAlertState.findOneAndUpdate(
      { key: a.key },
      { $set: { notifiedAt: now, notifiedSeverity: a.severity, updatedAt: now }, $setOnInsert: { key: a.key } },
      { upsert: true }
    );
    notified += 1;
  }
  if (!notified) return { notified: 0, recipients: 0 };

  await Promise.all(owners.map((o) => send({
    to: o.email,
    subject,
    text,
    html: `<p>The platform owner console has detected critical conditions:</p><ul>${critical
      .map((a) => `<li>${a.message}${a.detail ? ` <em>(${a.detail})</em>` : ''}</li>`).join('')}</ul>
<p><a href="${(process.env.APP_URL || 'http://localhost:8080')}/superadmin/dashboard">Open the console</a></p>
<p>You are receiving this because this account owns the EduOS platform.</p>`
  }).catch(() => { /* a failed address must not stop the others */ })));

  return { notified, recipients: owners.length };
}

// One full pass for the background monitor: probe, derive, decorate, notify.
async function scanAndNotify({ send } = {}) {
  const { platformHealth } = require('./platformHealth');
  const [health, incidents, unmanaged, firstUnmanaged] = await Promise.all([
    platformHealth(),
    PlatformIncident.find({ status: { $ne: 'resolved' } }).sort({ createdAt: -1 }).limit(20).lean(),
    School.countDocuments({ archived: { $ne: true }, directorAdminId: null }),
    School.findOne({ archived: { $ne: true }, directorAdminId: null }).sort({ createdAt: 1 }).select('createdAt').lean()
  ]);
  const derived = deriveAlerts({ health, incidents, unmanaged, unmanagedDetectedAt: firstUnmanaged?.createdAt || null });
  const { alerts } = await withState(derived);
  const result = await notifyCritical(alerts, { send });
  state.lastRunAt = new Date();
  state.lastError = '';
  state.lastNotified = result.notified;
  return { ...result, total: alerts.length };
}

let timer = null;
const state = { lastRunAt: null, lastError: '', lastNotified: 0 };
const RUN_EVERY_MS = 5 * 60 * 1000;

// Started from index.js so it only runs in a real server process. The initial
// scan is deferred a moment so it never competes with start-up.
function startPlatformAlertMonitor() {
  if (timer) return timer;
  setTimeout(() => scanAndNotify().catch((err) => {
    state.lastRunAt = new Date();
    state.lastError = err.message;
  }), 15 * 1000).unref?.();
  timer = setInterval(() => {
    scanAndNotify().catch((err) => {
      state.lastRunAt = new Date();
      state.lastError = err.message;
      console.error('[platformAlerts] scan failed:', err.message);
    });
  }, RUN_EVERY_MS);
  timer.unref?.();
  return timer;
}

function status() {
  return {
    running: Boolean(timer),
    lastRunAt: state.lastRunAt,
    lastError: state.lastError,
    lastNotified: state.lastNotified,
    intervalMs: RUN_EVERY_MS
  };
}

module.exports = {
  deriveAlerts,
  withState,
  acknowledge,
  unacknowledge,
  snooze,
  clear,
  notifyCritical,
  scanAndNotify,
  startPlatformAlertMonitor,
  status
};
