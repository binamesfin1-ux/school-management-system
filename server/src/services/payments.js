const { School, Subscription, Payment, Notification } = require('../models');

function startOfDay(d) {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

function addMonths(d, n) {
  const x = new Date(d);
  const day = x.getDate();
  x.setMonth(x.getMonth() + n);
  // If the target month has fewer days, clamp to its last day.
  if (x.getDate() < day) x.setDate(0);
  return x;
}

function clampDate(d) {
  const x = new Date(d || Date.now());
  x.setHours(0, 0, 0, 0);
  return x;
}

// Days until due (positive = due in future, negative = days past due).
function daysUntilDue(sub) {
  if (!sub || !sub.dueDate) return null;
  const due = startOfDay(sub.dueDate);
  const now = startOfDay(new Date());
  return Math.round((due - now) / (1000 * 60 * 60 * 24));
}

// Reminder level based on days-until-due and grace period.
//   level 'approaching'      -> due in future (e.g. 7+ days out)
//   level 'tomorrow'          -> due tomorrow
//   level 'today'             -> due today
//   level 'overdue'           -> past due but within grace (suspended when grace exceeds)
function reminderFor(sub, graceDays) {
  if (!sub || !sub.dueDate) return { level: 'none', message: '' };
  const d = daysUntilDue(sub);
  if (d === null) return { level: 'none', message: '' };
  if (d > 1) {
    return { level: 'approaching', message: `Payment of ${sub.monthlyFee} ETB is due in ${d} days (${sub.dueDate.toISOString().slice(0, 10)}). Please renew to keep your school active.` };
  }
  if (d === 1) {
    return { level: 'tomorrow', message: `Payment of ${sub.monthlyFee} ETB is due TOMORROW (${sub.dueDate.toISOString().slice(0, 10)}). Renew now to avoid disruption.` };
  }
  if (d === 0) {
    return { level: 'today', message: `Payment of ${sub.monthlyFee} ETB is due TODAY. Renew to keep your school running.` };
  }
  return { level: 'overdue', message: `Payment of ${sub.monthlyFee} ETB is ${-d} day(s) overdue. Your school will be suspended after a ${graceDays}-day grace period.` };
}

// Evaluate a single subscription against the clock and apply reminders + suspension.
// Returns a summary of what changed.
async function evaluateSubscription(sub, opts = {}) {
  const { dryRun = false } = opts;
  const result = { _id: sub._id, changed: [], notifications: 0 };

  const plan = sub.planId
    ? await require('../models').PaymentPlan.findById(sub.planId).catch(() => null)
    : null;
  const graceDays = (plan && plan.graceDays) || sub.graceDays || 3;

  // Only evaluate subscriptions that have a due date (started) and haven't been paid up.
  if (!sub.dueDate) return result;

  const rem = reminderFor(sub, graceDays);
  const now = new Date();
  const last = sub.reminderLastLevel || '';
  const subject = await require('../models').School.findById(sub.schoolId).catch(() => null);

  // --- Send reminder notifications at each escalation (approaching -> tomorrow -> today -> overdue).
  const escalateTo = { approaching: 1, tomorrow: 2, today: 3, overdue: 4 };
  const shouldRemind = rem.level !== 'none' &&
    (escalateTo[rem.level] > (escalateTo[last] || 0) ||
     (sub.reminderLastSent && (now - sub.reminderLastSent > 12 * 3600 * 1000)));
  if (shouldRemind) {
    if (!dryRun && subject) {
      // Never let a failed notification abort the rest of the evaluation — the
      // status change and suspension below are the parts that actually matter.
      try {
        await Notification.create({
          schoolId: sub.schoolId,
          type: 'system',
          recipientType: 'admin',
          audiences: ['school_admin'],
          title: 'Subscription reminder',
          content: rem.message
        });
        result.notifications += 1;
      } catch (e) {
        console.error('[billing] reminder notification failed for sub', String(sub._id), '-', e.message);
      }
    }
    if (!dryRun) {
      sub.reminderLastLevel = rem.level;
      sub.reminderLastSent = now;
      result.changed.push('reminder:' + rem.level);
    }
  }

  // --- Apply status.
  let status = 'active';
  if (rem.level === 'approaching') status = 'approaching_due';
  else if (rem.level === 'tomorrow' || rem.level === 'today') status = 'approaching_due';
  else if (rem.level === 'overdue') status = 'overdue';
  if (!dryRun && status !== sub.status) {
    sub.status = status;
    sub.updatedAt = now;
    result.changed.push('status:' + status);
  }

  // --- Apply suspension after grace period expires.
  const isSuspended = rem.level === 'overdue' && -daysUntilDue(sub) > graceDays;
  if (isSuspended && !dryRun) {
    if (sub.status !== 'suspended') { sub.status = 'suspended'; sub.updatedAt = now; result.changed.push('status:suspended'); }
    if (subject) {
      if (!subject.suspended) {
        subject.suspended = true;
        subject.suspensionReason = `Subscription expired ${addDays(sub.dueDate, graceDays).toISOString().slice(0, 10)}. Payment is overdue.`;
        subject.suspensionStartsAt = now;
        await subject.save();
        result.changed.push('school:suspended');
      }
      // Notify once on suspension.
      if (!result.changed.includes('reminder:overdue') && !sub.reminderLastSent) {
        // covered by reminder logic above
      }
    }
  } else if (!isSuspended && !dryRun && subject && subject.suspended) {
    // Grace period covers it again? Only auto-revive if we're not suspended-but-unpaid.
    // We do NOT revive here; reviving only happens after payment verification.
  }

  if (!dryRun && result.changed.length && sub.isModified) {
    try { await sub.save(); } catch  {}
  }

  return result;
}

// Recompute a subscription's status from its due date (no side effects).
function recomputeStatus(sub, graceDays = 3) {
  const rem = reminderFor(sub, graceDays);
  if (rem.level === 'approaching' || rem.level === 'tomorrow' || rem.level === 'today') return 'approaching_due';
  if (rem.level === 'overdue') {
    const d = daysUntilDue(sub);
    return -d > graceDays ? 'suspended' : 'overdue';
  }
  return 'active';
}

// Verify a payment: mark it verified, extend the subscription cycle, clear suspension.
async function verifyPayment(paymentId, actorUsername) {
  const payment = await Payment.findById(paymentId);
  if (!payment) throw new Error('Payment not found');
  if (payment.status === 'verified') return payment;

  const subject = await School.findById(payment.schoolId);
  if (!subject) throw new Error('School not found');

  let sub = payment.subscriptionId
    ? await Subscription.findById(payment.subscriptionId)
    : await Subscription.findOne({ schoolId: payment.schoolId });

  // Base the new due date on today (renewal starts now), or extend from the old due date
  // if it's still in the future (paid ahead).
  const base = sub && sub.dueDate && sub.dueDate > new Date() ? sub.dueDate : new Date();
  const coverPeriodStart = new Date();
  const coverPeriodEnd = addMonths(clampDate(base), 1);

  if (!sub) {
    sub = await Subscription.create({
      schoolId: payment.schoolId,
      planId: payment.planId || null,
      planName: payment.planName,
      monthlyFee: payment.amount,
      status: 'active',
      dueDate: coverPeriodEnd,
      lastPaymentDate: coverPeriodStart
    });
  } else {
    sub.status = 'active';
    sub.dueDate = coverPeriodEnd;
    sub.lastPaymentDate = coverPeriodStart;
    sub.reminderLastLevel = '';
    sub.reminderLastSent = null;
    sub.updatedAt = new Date();
    await sub.save();
  }

  payment.subscriptionId = sub._id;
  payment.coverPeriodStart = coverPeriodStart;
  payment.coverPeriodEnd = coverPeriodEnd;
  payment.status = 'verified';
  payment.verifiedBy = actorUsername;
  payment.verifiedAt = new Date();
  await payment.save();

  // Clear any school-level suspension and mark premium active.
  subject.suspended = false;
  subject.suspensionReason = '';
  subject.suspensionStartsAt = null;
  subject.isPremium = true;
  if (subject.premium) subject.premium.active = true;
  await subject.save();

  await Notification.create({
    schoolId: payment.schoolId, type: 'system',
    recipientType: 'admin',
    audiences: ['school_admin'],
    title: 'Payment verified',
    content: `Payment of ${payment.amount} ETB verified. Your subscription is active until ${coverPeriodEnd.toISOString().slice(0, 10)}.`
  });

  return payment;
}

module.exports = {
  startOfDay, addDays, addMonths, daysUntilDue, reminderFor,
  evaluateSubscription, recomputeStatus, verifyPayment
};
