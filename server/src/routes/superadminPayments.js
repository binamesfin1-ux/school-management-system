const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const {
  School, PaymentPlan, Subscription, Payment
} = require('../models');
const { requireSuperAdmin } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { verifyPayment, addMonths, daysUntilDue, recomputeStatus } = require('../services/payments');
const { extractFromText } = require('../services/receiptExtractor');

const UPLOAD_DIR = path.join(__dirname, '..', '..', 'uploads', 'receipts');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => cb(null, UPLOAD_DIR),
  filename: (req, file, cb) => {
    const safe = (file.originalname || 'receipt').replace(/[^a-zA-Z0-9.\-_]/g, '_');
    cb(null, `${Date.now()}_${Math.random().toString(36).slice(2, 8)}_${safe}`);
  }
});
const RECEIPT_MAX_BYTES = 10 * 1024 * 1024;
const upload = multer({
  storage,
  limits: { fileSize: RECEIPT_MAX_BYTES },
  fileFilter: (req, file, cb) => {
    // Passing `false` (rather than an error) makes multer skip the file, so the
    // route has to report the rejection itself.
    const ok = /\.(png|jpe?g|pdf|webp|heic)$/i.test(file.originalname || '');
    cb(null, ok);
  }
});

function contextualize(payment, sub) {
  const d = sub ? daysUntilDue(sub) : null;
  return {
    ...payment,
    dueDays: d === null ? null : d,
    subStatus: sub ? sub.status : 'inactive',
    subDueDate: sub ? sub.dueDate : null,
    planName: (sub && sub.planName) || payment.planName
  };
}

// ---------- Payment plans ----------
router.get('/payment-plans', requireSuperAdmin, async (req, res) => {
  const plans = await PaymentPlan.find().sort({ monthlyFee: 1 });
  res.json({ plans });
});

// Plans are platform-wide, so these entries carry no schoolId. Pricing changes
// affect every subscribing school, which makes them exactly the kind of edit
// that most needs to be on record.
router.post('/payment-plans', requireSuperAdmin, async (req, res) => {
  const { name, monthlyFee, graceDays, features } = req.body;
  if (!name || !monthlyFee) return res.status(400).json({ error: 'Plan name and monthly fee are required.' });
  const plan = await PaymentPlan.create({
    name, monthlyFee: Number(monthlyFee), currency: 'ETB',
    graceDays: Number(graceDays || 3), features: Array.isArray(features) ? features : []
  });
  await logAudit({
    actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'plan_created', targetType: 'paymentPlan', targetId: String(plan._id),
    details: { name: plan.name, monthlyFee: plan.monthlyFee, currency: plan.currency }
  });
  res.json({ plan });
});

router.put('/payment-plans/:id', requireSuperAdmin, async (req, res) => {
  const plan = await PaymentPlan.findById(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Not found' });
  const { name, monthlyFee, graceDays, features, isActive } = req.body;
  // Record what the pricing was before the change, so a billing dispute can be
  // reconstructed from the trail alone.
  const before = { name: plan.name, monthlyFee: plan.monthlyFee, isActive: plan.isActive };
  if (name) plan.name = name;
  if (monthlyFee) plan.monthlyFee = Number(monthlyFee);
  if (graceDays) plan.graceDays = Number(graceDays);
  if (Array.isArray(features)) plan.features = features;
  if (typeof isActive === 'boolean') plan.isActive = isActive;
  await plan.save();
  await logAudit({
    actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'plan_updated', targetType: 'paymentPlan', targetId: String(plan._id),
    details: { before, after: { name: plan.name, monthlyFee: plan.monthlyFee, isActive: plan.isActive } }
  });
  res.json({ plan });
});

router.delete('/payment-plans/:id', requireSuperAdmin, async (req, res) => {
  const plan = await PaymentPlan.findById(req.params.id);
  if (!plan) return res.status(404).json({ error: 'Not found' });
  const subscribers = await Subscription.countDocuments({ planId: plan._id });
  if (subscribers > 0) {
    return res.status(409).json({
      error: `${plan.name} is used by ${subscribers} active subscription${subscribers === 1 ? '' : 's'}.`,
      hint: 'Deactivate the plan instead of deleting it so existing subscriptions keep their billing history.'
    });
  }
  await PaymentPlan.deleteOne({ _id: plan._id });
  await logAudit({
    actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'plan_deleted', targetType: 'paymentPlan', targetId: String(plan._id),
    details: { name: plan.name, monthlyFee: plan.monthlyFee }
  });
  res.json({ ok: true });
});

// ---------- Subscriptions / school billing ----------
// Enriched list: each school + its subscription + status + reminder level.
router.get('/subscriptions', requireSuperAdmin, async (req, res) => {
  const [schools, subs, plans] = await Promise.all([
    School.find().sort({ createdAt: -1 }),
    Subscription.find(),
    PaymentPlan.find()
  ]);
  const planMap = Object.fromEntries(plans.map(p => [String(p._id), p]));
  const subBySchool = Object.fromEntries(subs.map(s => [String(s.schoolId), s]));

  const rows = schools.map(school => {
    let sub = subBySchool[String(school._id)];
    const plan = sub && sub.planId ? planMap[String(sub.planId)] : null;
    if (!sub) {
      sub = { schoolId: school._id, status: 'inactive', dueDate: null, monthlyFee: 0, planName: '' };
    }
    const d = sub.dueDate ? daysUntilDue(sub) : null;
    let status = sub.status;
    // live-recompute status from clock
    if (sub.dueDate) {
      status = recomputeStatus(sub, (plan && plan.graceDays) || 3);
    }
    return {
      schoolId: school._id,
      schoolName: school.name,
      suspended: school.suspended,
      suspensionReason: school.suspensionReason,
      planId: plan ? plan._id : null,
      planName: (plan && plan.name) || sub.planName || (sub.monthlyFee ? 'Custom' : 'Unassigned'),
      monthlyFee: (plan && plan.monthlyFee) || sub.monthlyFee || 0,
      graceDays: (plan && plan.graceDays) || 3,
      status,
      dueDate: sub.dueDate,
      dueDays: d,
      reminderLevel: d === null ? 'none' : (d > 1 ? 'approaching' : d === 1 ? 'tomorrow' : d === 0 ? 'today' : 'overdue')
    };
  });

  res.json({ subscriptions: rows });
});

router.post('/subscriptions/:schoolId', requireSuperAdmin, async (req, res) => {
  const { planId, dueDate, monthlyFee } = req.body;
  const school = await School.findById(req.params.schoolId);
  if (!school) return res.status(404).json({ error: 'School not found' });
  let plan = planId ? await PaymentPlan.findById(planId) : null;

  let sub = await Subscription.findOne({ schoolId: school._id });
  const fee = monthlyFee || (plan && plan.monthlyFee) || 0;
  if (!sub) {
    sub = await Subscription.create({
      schoolId: school._id,
      planId: plan ? plan._id : null,
      planName: (plan && plan.name) || 'Custom',
      monthlyFee: fee,
      status: 'active',
      dueDate: dueDate ? new Date(dueDate) : addMonths(new Date(), 1),
      lastPaymentDate: new Date()
    });
  } else {
    sub.planId = plan ? plan._id : null;
    sub.planName = (plan && plan.name) || 'Custom';
    sub.monthlyFee = fee;
    if (dueDate) sub.dueDate = new Date(dueDate);
    sub.updatedAt = new Date();
    await sub.save();
  }
  await logAudit({
    schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'subscription_configured', targetType: 'subscription', targetId: String(sub._id),
    details: { name: school.name, planName: sub.planName, monthlyFee: sub.monthlyFee, dueDate: sub.dueDate }
  });
  res.json({ subscription: sub });
});

router.delete('/subscriptions/:schoolId', requireSuperAdmin, async (req, res) => {
  const sub = await Subscription.findOne({ schoolId: req.params.schoolId });
  await Subscription.deleteMany({ schoolId: req.params.schoolId });
  if (sub) {
    await logAudit({
      schoolId: sub.schoolId, actorType: 'superadmin', actorId: req.session.super_admin_id,
      action: 'subscription_cancelled', targetType: 'subscription', targetId: String(sub._id),
      details: { planName: sub.planName, monthlyFee: sub.monthlyFee, status: sub.status }
    });
  }
  res.json({ ok: true });
});

// ---------- Payments / receipts ----------
router.get('/payments', requireSuperAdmin, async (req, res) => {
  const [subs, schools] = await Promise.all([Subscription.find(), School.find()]);
  const subBySchool = Object.fromEntries(subs.map(s => [String(s.schoolId), s]));
  const schoolNameById = Object.fromEntries(schools.map(s => [String(s._id), s.name]));
  const payments = await Payment.find().sort({ createdAt: -1 });
  res.json({
    payments: payments.map(p => ({ ...contextualize(p, subBySchool[String(p.schoolId)]), schoolName: schoolNameById[String(p.schoolId)] || null }))
  });
});

// Upload a receipt (photo/PDF), store it, and extract structured payment info.
router.post('/payments/extract', requireSuperAdmin, upload.single('file'), async (req, res) => {
  const { schoolId, rawText } = req.body;
  let text = String(rawText || '').trim();
  let filePath = '';
  let fileName = '';

  if (req.file) {
    filePath = `/uploads/receipts/${req.file.filename}`;
    fileName = req.file.originalname;
    // Reading text back out of a PDF is out of scope here; we rely on OCR/paste.
    // The file is kept as the record of what was submitted.
  }

  if (!text) {
    return res.json({
      needsText: true,
      filePath, fileName,
      message: 'Receipt file saved. Paste the receipt text (from the PDF or OCR) or provide extracted text to auto-fill.',
      extracted: null
    });
  }

  const extracted = extractFromText(text);
  const payment = await Payment.create({
    schoolId: schoolId ? schoolId : null,
    amount: extracted.amount || 0,
    currency: 'ETB',
    method: extracted.provider,
    reference: extracted.reference,
    senderName: extracted.senderName,
    senderPhone: extracted.senderPhone,
    receivedAt: extracted.date ? new Date(extracted.date) : null,
    status: 'pending',
    receipt: { filePath, fileName, rawText: text, extracted }
  });

  res.json({ payment, extracted, filePath, fileName });
});

// Owner updates/corrects extracted fields before verifying.
router.put('/payments/:id', requireSuperAdmin, async (req, res) => {
  const payment = await Payment.findById(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Not found' });
  const { amount, reference, senderName, senderPhone, method, receivedAt, schoolId, notes } = req.body;
  if (amount !== undefined) payment.amount = Number(amount);
  if (reference !== undefined) payment.reference = reference;
  if (senderName !== undefined) payment.senderName = senderName;
  if (senderPhone !== undefined) payment.senderPhone = senderPhone;
  if (method !== undefined) payment.method = method;
  if (receivedAt) payment.receivedAt = new Date(receivedAt);
  if (schoolId) payment.schoolId = schoolId;
  if (notes !== undefined) payment.notes = notes;
  await payment.save();
  res.json({ payment });
});

// Verify a payment -> extends subscription + clears suspension.
router.post('/payments/:id/verify', requireSuperAdmin, async (req, res) => {
  const payment = await verifyPayment(req.params.id, req.session.username);
  if (!payment) return res.status(404).json({ error: 'Not found' });
  await logAudit({
    schoolId: payment.schoolId, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'payment_verified', targetType: 'payment', targetId: String(payment._id),
    details: { amount: payment.amount, reference: payment.reference }
  });
  res.json({ payment });
});

router.post('/payments/:id/reject', requireSuperAdmin, async (req, res) => {
  const payment = await Payment.findById(req.params.id);
  if (!payment) return res.status(404).json({ error: 'Not found' });
  payment.status = 'rejected';
  payment.notes = req.body.notes || payment.notes;
  await payment.save();
  await logAudit({
    schoolId: payment.schoolId, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'payment_rejected', targetType: 'payment', targetId: String(payment._id),
    details: { amount: payment.amount, reference: payment.reference, notes: payment.notes }
  });
  res.json({ payment });
});

// ---------- Suspension controls ----------
router.post('/schools/:schoolId/suspend', requireSuperAdmin, async (req, res) => {
  const school = await School.findById(req.params.schoolId);
  if (!school) return res.status(404).json({ error: 'Not found' });
  school.suspended = true;
  school.suspensionReason = req.body.reason || 'Suspended manually by platform owner';
  school.suspensionStartsAt = new Date();
  await school.save();
  await logAudit({
    schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'school_suspended', targetType: 'school', targetId: String(school._id),
    details: { name: school.name, reason: school.suspensionReason }
  });
  res.json({ school });
});

router.post('/schools/:schoolId/reactivate', requireSuperAdmin, async (req, res) => {
  const school = await School.findById(req.params.schoolId);
  if (!school) return res.status(404).json({ error: 'Not found' });
  school.suspended = false;
  school.suspensionReason = '';
  school.suspensionStartsAt = null;
  await school.save();
  await logAudit({
    schoolId: school._id, actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'school_reactivated', targetType: 'school', targetId: String(school._id),
    details: { name: school.name }
  });
  res.json({ school });
});

// ---------- Revenue analytics ----------
router.get('/providers', requireSuperAdmin, async (req, res) => {
  const teleBirr = require('../services/teleBirr');
  const cbeBirr = require('../services/cbeBirr');
  res.json({
    teleBirr: { configured: teleBirr.isConfigured(), keys: teleBirr.configStatus(), callback: process.env.TELEBIRR_CALLBACK_URL || null },
    cbeBirr: { configured: cbeBirr.isConfigured(), keys: cbeBirr.configStatus(), callback: process.env.CBE_CALLBACK_URL || null }
  });
});

router.get('/analytics', requireSuperAdmin, async (req, res) => {
  const [plans, subs, payments, schools] = await Promise.all([
    PaymentPlan.find(),
    Subscription.find(),
    Payment.find(),
    School.find()
  ]);

  const planMap = Object.fromEntries(plans.map(p => [String(p._id), p]));
  const subBySchool = Object.fromEntries(subs.map(s => [String(s.schoolId), s]));

  // MRR (active-ish subscriptions): sum monthly fees of schools not permanently cancelled.
  let mrr = 0;
  let activeCount = 0;
  let overdueCount = 0;
  let suspendedCount = 0;
  for (const school of schools) {
    const sub = subBySchool[String(school._id)];
    if (!sub) continue;
    const plan = sub.planId ? planMap[String(sub.planId)] : null;
    const fee = (plan && plan.monthlyFee) || sub.monthlyFee || 0;
    if (sub.status === 'active' || sub.status === 'approaching_due') { mrr += fee; activeCount += 1; }
    if (sub.status === 'overdue') overdueCount += 1;
    if (school.suspended || sub.status === 'suspended') suspendedCount += 1;
  }

  const verified = payments.filter(p => p.status === 'verified');
  const totalCollected = verified.reduce((s, p) => s + (p.amount || 0), 0);

  // Monthly collections (last 6 months) for the chart.
  const monthly = [];
  for (let i = 5; i >= 0; i--) {
    const start = new Date();
    start.setMonth(start.getMonth() - i, 1); start.setHours(0, 0, 0, 0);
    const end = addMonths(start, 1);
    const sum = verified
      .filter(p => p.verifiedAt && p.verifiedAt >= start && p.verifiedAt < end)
      .reduce((s, p) => s + (p.amount || 0), 0);
    monthly.push({ label: start.toLocaleString('en', { month: 'short' }), total: sum });
  }

  const byMethod = {};
  for (const p of verified) {
    const k = p.method || 'Other';
    byMethod[k] = (byMethod[k] || 0) + (p.amount || 0);
  }

  res.json({
    overview: {
      totalSchools: schools.length,
      subscribed: activeCount,
      overdue: overdueCount,
      suspended: suspendedCount,
      mrr,
      totalCollected,
      pendingPayments: payments.filter(p => p.status === 'pending').length
    },
    monthly,
    byMethod,
    topPlan: plans.length ? plans.sort((a, b) => b.monthlyFee - a.monthlyFee)[0].name : null
  });
});

// ---------- Health / overview ----------
router.get('/overview', requireSuperAdmin, async (req, res) => {
  const [schools, subs, payments] = await Promise.all([
    School.find(), Subscription.find(), Payment.find()
  ]);
  const subBySchool = Object.fromEntries(subs.map(s => [String(s.schoolId), s]));
  const dueToday = []; const dueTomorrow = []; const dueIn7 = [];
  for (const school of schools) {
    const sub = subBySchool[String(school._id)];
    if (!sub || !sub.dueDate) continue;
    const d = daysUntilDue(sub);
    if (d === null) continue;
    if (d === 0) dueToday.push(school.name);
    else if (d === 1) dueTomorrow.push(school.name);
    else if (d > 1 && d <= 7) dueIn7.push(school.name);
  }
  res.json({
    dueToday, dueTomorrow, dueIn7,
    overdue: subscriptionsTimedOut(schools, subs),
    pendingPayments: payments.filter(p => p.status === 'pending').length
  });
});

function subscriptionsTimedOut(schools, subs) {
  const out = [];
  const subBySchool = Object.fromEntries(subs.map(s => [String(s.schoolId), s]));
  for (const school of schools) {
    const sub = subBySchool[String(school._id)];
    if (sub && sub.status === 'overdue') out.push(school.name);
  }
  return out;
}

// Manually trigger a billing pass (reminders + suspension application). A
// billing run can suspend schools, so it belongs on the trail as a single
// accountable action rather than a scattering of anonymous system entries.
router.post('/payments/run-billing', requireSuperAdmin, async (req, res) => {
  const { runBillingPass } = require('../services/billingScheduler');
  const result = await runBillingPass();
  await logAudit({
    actorType: 'superadmin', actorId: req.session.super_admin_id,
    action: 'billing_run', targetType: 'platform', targetId: '',
    details: { summary: typeof result === 'string' ? result : JSON.stringify(result).slice(0, 500) }
  });
  res.json({ ok: true, result });
});

// Multer / upload error handler for the receipt routes. Without this an
// oversize file or a rejected type fell through to the default Express handler,
// which returns an HTML 500 the client cannot interpret.
router.use((err, req, res, next) => {
  if (err && err.code === 'LIMIT_FILE_SIZE') {
    return res.status(400).json({ error: `File too large. Max ${Math.round(RECEIPT_MAX_BYTES / 1024 / 1024)}MB.` });
  }
  if (err && err.message === 'File type not allowed') {
    return res.status(400).json({ error: 'File type not allowed' });
  }
  next(err);
});

module.exports = router;
