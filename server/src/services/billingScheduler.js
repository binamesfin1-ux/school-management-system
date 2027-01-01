const { Subscription } = require('../models');
const { evaluateSubscription } = require('./payments');

// Run a full billing pass: evaluate every subscription against the clock,
// sending reminders and applying suspensions for overdue accounts.
async function runBillingPass() {
  const subs = await Subscription.find({ status: { $ne: 'inactive' } });
  const stats = { evaluated: 0, reminders: 0, suspended: 0, errors: 0 };
  for (const sub of subs) {
    stats.evaluated += 1;
    try {
      const res = await evaluateSubscription(sub);
      stats.reminders += res.notifications || 0;
      if (res.changed.includes('school:suspended')) stats.suspended += 1;
    } catch (e) {
      stats.errors += 1;
      console.error('[billing] error sub', sub._id, e.message);
    }
  }
  if (subs.length) {
    console.log(`[billing] pass complete: ${subs.length} subs, ${stats.reminders} reminders, ${stats.suspended} newly suspended, ${stats.errors} errors`);
  }
  return stats;
}

let timer = null;
function startBillingScheduler(intervalMs = 6 * 3600 * 1000) {
  // Run soon after startup, then periodically.
  setTimeout(() => { runBillingPass().catch(e => console.error('[billing] startup pass error', e.message)); }, 5000);
  timer = setInterval(() => { runBillingPass().catch(e => console.error('[billing] pass error', e.message)); }, intervalMs);
  if (timer.unref) timer.unref();
  console.log('[billing] scheduler started');
}

module.exports = { runBillingPass, startBillingScheduler };
