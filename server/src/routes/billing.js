const express = require('express');
const router = express.Router();
const {
  School, Subscription, PaymentPlan, Payment
} = require('../models');
const { requireAdmin, requireDirector } = require('../middleware/auth');
const { daysUntilDue, recomputeStatus } = require('../services/payments');
const teleBirr = require('../services/teleBirr');
const cbeBirr = require('../services/cbeBirr');

// Enrich school subscription for the director view.
async function billingStatus(schoolId) {
  const [school, sub] = await Promise.all([
    School.findById(schoolId),
    Subscription.findOne({ schoolId })
  ]);
  if (!school) return null;
  let effective = sub;
  if (!effective && school.premium && school.premium.active) {
    effective = {
      status: 'active', monthlyFee: 0, dueDate: null, planName: school.premium.plan || 'Premium',
      schoolId, planId: null, graceDays: 3
    };
  }
  let dueDays = null;
  let status = effective && effective.status ? effective.status : 'inactive';
  if (effective && effective.dueDate) {
    dueDays = daysUntilDue(effective);
    status = recomputeStatus(effective, effective.graceDays || 3);
  }
  return {
    schoolId,
    schoolName: school.name,
    suspended: school.suspended,
    suspensionReason: school.suspensionReason,
    planName: effective ? effective.planName : '—',
    monthlyFee: effective ? effective.monthlyFee || 0 : 0,
    dueDate: effective ? effective.dueDate : null,
    dueDays,
    status
  };
}

// Director's own billing / subscription status, + whether live checkout is ready.
router.get('/status', requireAdmin, async (req, res) => {
  try {
    const status = await billingStatus(req.session.school_id);
    if (!status) return res.status(404).json({ error: 'School not found' });
    res.json({
      status,
      providers: {
        teleBirr: { configured: teleBirr.isConfigured(), keys: teleBirr.configStatus() },
        cbeBirr: { configured: cbeBirr.isConfigured(), keys: cbeBirr.configStatus() }
      }
    });
  } catch (e) {
    console.error('[billing] status error', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// Schedule: what the director owes (next cycle) and the payment methods.
router.post('/checkout', requireDirector, async (req, res) => {
  try {
    const { provider, phone, password, account } = req.body; // 'teleBirr' | 'cbeBirr'
    const schoolId = req.session.school_id;
    const school = await School.findById(schoolId);
    if (!school) return res.status(404).json({ error: 'School not found' });

    let sub = await Subscription.findOne({ schoolId });
    let plan;
    if (sub && sub.planId) plan = await PaymentPlan.findById(sub.planId);
    const amount = (plan && plan.monthlyFee) || (sub && sub.monthlyFee) || 0;
    if (!amount) return res.status(400).json({ error: 'No fee configured for your subscription.' });

    const reference = `EDUOS-${schoolId.toString().slice(-6).toUpperCase()}-${Date.now()}`;
    const description = `EduOS monthly subscription (${(plan && plan.name) || 'custom'})`;

    let gw = provider === 'cbeBirr' ? cbeBirr : teleBirr;
    let configured = gw.isConfigured();
    if (!configured) {
      // Honest state: record the intent as pending so the director can complete
      // via the official transaction-reference fallback, but do NOT fake success.
      const payment = await Payment.create({
        schoolId, planId: plan ? plan._id : null, planName: (plan && plan.name) || '',
        amount, currency: 'ETB', method: provider === 'cbeBirr' ? 'CBE Birr' : 'TeleBirr',
        reference, status: 'pending', provider: provider === 'cbeBirr' ? 'cbeBirr' : 'teleBirr',
        providerRef: reference, initiatedBy: req.session.username, initiatedAt: new Date(),
        notes: 'Checkout requested but live payment gateway is not configured yet.'
      });
      return res.status(200).json({
        configured: false,
        payment: payment,
        message: `${provider === 'cbeBirr' ? 'CBE Birr' : 'TeleBirr'} live checkout is not configured yet. Please complete your payment through your bank/TeleBirr and enter the official transaction reference for verification.`,
        reference
      });
    }

    const intent = await gw.initiatePayment({ amount, reference, description, schoolId, phone, password, account });
    const payment = await Payment.create({
      schoolId, planId: plan ? plan._id : null, planName: (plan && plan.name) || '',
      amount, currency: 'ETB', method: provider === 'cbeBirr' ? 'CBE Birr' : 'TeleBirr',
      reference, status: 'pending', provider: provider === 'cbeBirr' ? 'cbeBirr' : 'teleBirr',
      providerIntentId: intent.txnId, providerRef: reference, paymentUrl: intent.paymentUrl,
      initiatedBy: req.session.username, initiatedAt: new Date(),
      callbackData: { phone: phone || account || '', hasPassword: !!password }
    });
    res.json({ configured: true, payment, paymentUrl: intent.paymentUrl });
  } catch (e) {
    console.error('[billing] checkout error', e);
    res.status(e.name === 'NotConfiguredError' ? 200 : 500).json({
      configured: false,
      message: e.message || 'Checkout failed.'
    });
  }
});

// Fallback (works today, offline): director submits the official TeleBirr/CBE
// Birr transaction reference from their bank. Creates a pending payment for the
// owner to verify, and if a live callback later matches, it auto-verifies.
router.post('/reference', requireDirector, async (req, res) => {
  try {
    const { method, reference, amount, receivedAt } = req.body;
    if (!method || !reference) {
      return res.status(400).json({ error: 'Payment method and transaction reference are required.' });
    }
    const schoolId = req.session.school_id;
    const sub = await Subscription.findOne({ schoolId });
    let planDoc = null;
    if (sub && sub.planId) planDoc = await PaymentPlan.findById(sub.planId);
    const fee = Number(amount) || (planDoc && planDoc.monthlyFee) || (sub && sub.monthlyFee) || 0;

    const payment = await Payment.create({
      schoolId,
      planId: planDoc ? planDoc._id : null,
      planName: (planDoc && planDoc.name) || (sub && sub.planName) || '',
      amount: fee,
      currency: 'ETB',
      method,
      reference: String(reference).trim(),
      status: 'pending',
      provider: method === 'CBE Birr' || method === 'CBE' ? 'cbeBirr' : 'teleBirr',
      providerRef: String(reference).trim(),
      receivedAt: receivedAt ? new Date(receivedAt) : new Date(),
      initiatedBy: req.session.username,
      initiatedAt: new Date(),
      notes: 'Submitted by director for verification.'
    });
    res.json({ payment });
  } catch (e) {
    console.error('[billing] reference error', e);
    res.status(500).json({ error: 'Server error' });
  }
});

// A director can see their own payment history + statuses.
router.get('/payments', requireAdmin, async (req, res) => {
  const payments = await Payment.find({ schoolId: req.session.school_id }).sort({ createdAt: -1 });
  res.json({ payments });
});

module.exports = router;
