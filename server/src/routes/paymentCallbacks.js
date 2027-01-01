const express = require('express');
const router = express.Router();
const { Payment } = require('../models');
const { verifyPayment } = require('../services/payments');
const teleBirr = require('../services/teleBirr');
const cbeBirr = require('../services/cbeBirr');

// Public webhook endpoints called by the payment provider (TeleBirr / CBE Birr).
// These are unauthenticated by design (provider -> server), so verification is
// done via the provider's signature/secret and by matching our stored intent.

// TeleBirr callback.
router.post('/telebirr/callback', async (req, res) => {
  try {
    const result = teleBirr.verifyCallback(req.body, req.headers);
    console.log('[telebirr-callback]', JSON.stringify({ ...result, raw: undefined }));

    // An unsigned callback is just an anonymous POST. Without this gate anyone
    // who knows a reference could mark a pending payment as paid.
    if (!result.verified) {
      return res.status(401).json({ status: 'ignored', reason: 'unverified' });
    }
    if (!result.success) {
      return res.status(200).json({ status: 'ignored', reason: 'not_success' });
    }

    // Match by reference (payItemId) or txn id.
    const ref = result.reference || result.txnId;
    let payment = ref
      ? await Payment.findOne({ $or: [{ providerRef: ref }, { reference: ref }, { providerIntentId: result.txnId }] })
      : null;
    if (!payment) {
      return res.status(200).json({ status: 'unmatched', reason: 'no_payment' });
    }
    if (payment.status === 'verified') {
      return res.status(200).json({ status: 'already_verified' });
    }

    payment.callbackData = result.raw || req.body;
    await payment.save();

    await verifyPayment(payment._id, `provider:telebirr`);
    return res.status(200).json({ status: 'verified' });
  } catch (e) {
    console.error('[telebirr-callback] error', e);
    return res.status(500).json({ error: 'Server error' });
  }
});

// CBE Birr callback.
router.post('/cbebirr/callback', async (req, res) => {
  try {
    const result = cbeBirr.verifyCallback(req.body, req.headers);
    console.log('[cbebirr-callback]', JSON.stringify({ ...result, raw: undefined }));

    if (!result.verified) {
      return res.status(401).json({ status: 'ignored', reason: 'unverified' });
    }
    if (!result.success) {
      return res.status(200).json({ status: 'ignored', reason: 'not_success' });
    }

    const ref = result.reference || result.txnId;
    let payment = ref
      ? await Payment.findOne({ $or: [{ providerRef: ref }, { reference: ref }, { providerIntentId: result.txnId }] })
      : null;
    if (!payment) {
      return res.status(200).json({ status: 'unmatched', reason: 'no_payment' });
    }
    if (payment.status === 'verified') {
      return res.status(200).json({ status: 'already_verified' });
    }

    payment.callbackData = result.raw || req.body;
    await payment.save();

    await verifyPayment(payment._id, `provider:cbebirr`);
    return res.status(200).json({ status: 'verified' });
  } catch (e) {
    console.error('[cbebirr-callback] error', e);
    return res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
