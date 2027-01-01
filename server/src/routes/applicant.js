const express = require('express');
const router = express.Router();
const { requireApplicant } = require('../middleware/auth');
const { makeUploader } = require('../utils/upload');
const { DOC_MB, describeUploadError } = require('../utils/uploadLimits');
const { resolveStoredDocument } = require('../utils/documentStorage');
const {
  attachReportCard, ensureReportCardDocument, serializeDocument
} = require('../services/applicationDocuments');
const { logAudit } = require('../services/audit');
const { deleteRejectedRegistrationAccounts } = require('../services/registrationAccounts');

// Staged in the same disposable upload area as the public wizard, then validated
// and moved into private application storage by attachReportCard.
const { upload: applicantUpload } = makeUploader(
  'registrations',
  ['.pdf', '.jpg', '.jpeg', '.png'],
  DOC_MB
);

const CLOSED = new Set(['approved', 'rejected']);
const OPEN_FOR_MESSAGES = new Set(['pending', 'under_review', 'additional_info_required']);

function serializeAdmissionsMessage(message) {
  const raw = message && message.toObject ? message.toObject() : (message || {});
  return {
    id: String(raw._id || ''),
    kind: raw.kind === 'request_info' ? 'request_info' : 'message',
    body: raw.body || '',
    items: Array.isArray(raw.items) ? raw.items : [],
    senderName: raw.senderName || 'Admissions office',
    senderRole: raw.senderRole === 'applicant' ? 'applicant' : 'registrar',
    createdAt: raw.createdAt || null
  };
}

// The feed is append-only. Older applications created before the message
// history existed still surface their single stored request, even after newer
// staff updates have been appended.
function applicantMessages(reg) {
  const messages = (reg.admissionsMessages || []).map(serializeAdmissionsMessage);
  if (reg.admissionsMessageToApplicant) {
    const legacyKind = reg.status === 'additional_info_required' ? 'request_info' : 'message';
    const alreadyRecorded = messages.some((entry) => entry.body === reg.admissionsMessageToApplicant
      && (legacyKind !== 'request_info' || entry.kind === 'request_info'));
    if (!alreadyRecorded) {
      messages.unshift({
        id: 'legacy',
        kind: legacyKind,
        body: reg.admissionsMessageToApplicant,
        items: reg.outstandingRequirements || [],
        senderName: reg.reviewedBy || 'Admissions office',
        senderRole: 'registrar',
        createdAt: reg.reviewedAt || reg.updatedAt || null
      });
    }
  }
  return messages;
}

function hasRegistrarMessage(reg) {
  const messages = reg.admissionsMessages || [];
  if (messages.some((entry) => (entry.senderRole || 'registrar') !== 'applicant')) return true;
  return Boolean(reg.admissionsMessageToApplicant);
}

function applicantView(reg, document) {
  const messages = applicantMessages(reg);
  return {
    id: String(reg._id),
    applicationNumber: reg.applicationNumber || '',
    username: reg.applicantUsername || '',
    status: reg.status,
    step: reg.step,
    academicYear: reg.academicYear || '',
    grade: reg.grade,
    section: reg.section || '',
    stream: reg.stream || '',
    submittedAt: reg.submittedAt,
    reviewedAt: reg.reviewedAt || null,
    createdAt: reg.createdAt,
    updatedAt: reg.updatedAt,
    student: {
      fullName: (reg.studentInfo && reg.studentInfo.fullName) || '',
      email: (reg.studentInfo && reg.studentInfo.email) || '',
      phone: (reg.studentInfo && reg.studentInfo.phone) || '',
      age: (reg.studentInfo && reg.studentInfo.age) || null,
      photoPath: (reg.studentInfo && reg.studentInfo.photoPath) || ''
    },
    parent: {
      fullName: (reg.parentInfo && reg.parentInfo.fullName) || '',
      email: (reg.parentInfo && reg.parentInfo.email) || '',
      phone: (reg.parentInfo && reg.parentInfo.phone) || ''
    },
    payment: {
      required: !!(reg.payment && reg.payment.required),
      paid: !!(reg.payment && reg.payment.paid),
      verified: !!(reg.payment && reg.payment.verified),
      hasReceipt: !!(reg.payment && reg.payment.receiptPath)
    },
    reportCard: serializeDocument(document),
    message: reg.admissionsMessageToApplicant || '',
    messages,
    canMessageRegistrar: OPEN_FOR_MESSAGES.has(reg.status) && hasRegistrarMessage(reg),
    outstandingRequirements: reg.outstandingRequirements || [],
    rejectionReason: reg.status === 'rejected' ? (reg.rejectionReason || '') : '',
    email: reg.applicantCredentialsEmail || null,
    studentId: reg.status === 'approved' && reg.generated ? reg.generated.studentId : ''
  };
}

router.get('/application', requireApplicant, async (req, res) => {
  try {
    const reg = req.registration;
    const document = await ensureReportCardDocument(reg);
    res.json({ application: applicantView(reg, document) });
  } catch (err) {
    console.error('[applicant.js] application', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The applicant's own report card is served only to the owner of this
// application, through the httpOnly session cookie. It has no static URL.
router.get('/application/report-card', requireApplicant, async (req, res) => {
  try {
    const reg = req.registration;
    const document = await ensureReportCardDocument(reg);
    if (!document) return res.status(404).json({ error: 'No report card is on file.' });
    const absolute = resolveStoredDocument(document.storagePath);
    if (!absolute) return res.status(404).json({ error: 'The stored report card is no longer available.' });
    const download = String(req.query.download || '') === '1';
    const safeName = (document.originalFilename || 'report-card').replace(/[^\w.\- ]/g, '_');
    res.setHeader('Content-Type', document.fileType || 'application/octet-stream');
    res.setHeader('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename="${safeName}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(absolute);
  } catch (err) {
    console.error('[applicant.js] report-card', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/application/report-card', requireApplicant, applicantUpload.single('reportCard'), async (req, res) => {
  try {
    const reg = req.registration;
    if (CLOSED.has(reg.status)) {
      return res.status(409).json({ error: 'This application is closed. Contact the school office to change a document.' });
    }
    if (!req.file) return res.status(400).json({ error: 'Choose a report card file to upload.' });
    const existing = await ensureReportCardDocument(reg);
    if (existing && existing.reviewStatus === 'verified' && reg.status === 'pending') {
      return res.status(409).json({ error: 'Your report card is already verified. Contact the school office if it needs replacing.' });
    }
    const attached = await attachReportCard(reg, req.file, { uploadedBy: 'applicant' });
    if (attached.error) return res.status(attached.status || 400).json({ error: attached.error });
    await logAudit({
      schoolId: reg.schoolId, actorType: 'applicant', actorId: String(reg._id),
      action: 'application_document_upload', targetType: 'registration', targetId: String(reg._id),
      details: { category: 'previous_report_card', replacement: !!existing }
    }).catch(() => {});
    res.json({ reportCard: serializeDocument(attached.document), status: reg.status });
  } catch (err) {
    console.error('[applicant.js] report-card upload', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Applicants can reply to an existing conversation, but cannot start one. The
// first message must come from admissions staff; afterwards the applicant may
// send follow-ups while the application is still pending review.
router.post('/application/messages', requireApplicant, async (req, res) => {
  try {
    const reg = req.registration;
    if (!OPEN_FOR_MESSAGES.has(reg.status)) {
      return res.status(409).json({ error: 'This application is closed. Contact the school office if you need help.' });
    }
    if (!hasRegistrarMessage(reg)) {
      return res.status(403).json({
        error: 'You cannot message the registrar first. Wait for the school to send you a message; once they do, you can reply here.'
      });
    }
    const message = String((req.body && req.body.message) || '').trim().slice(0, 2000);
    if (!message) return res.status(400).json({ error: 'Write a reply first.' });
    const senderName = (reg.studentInfo && reg.studentInfo.fullName) || reg.applicantUsername || 'Applicant';
    reg.admissionsMessages = [
      ...(reg.admissionsMessages || []),
      {
        kind: 'message',
        body: message,
        items: [],
        senderName,
        senderRole: 'applicant',
        createdAt: new Date()
      }
    ].slice(-100);
    reg.updatedAt = new Date();
    await reg.save();
    await logAudit({
      schoolId: reg.schoolId, actorType: 'applicant', actorId: String(reg._id),
      action: 'registration_applicant_message', targetType: 'registration', targetId: String(reg._id),
      details: { length: message.length }
    }).catch(() => {});
    const { notifyAdmins } = require('../ws');
    notifyAdmins?.(reg.schoolId, {
      type: 'registration',
      message: `${senderName} replied to the admissions office`,
      from: 'applicant',
      registrationId: String(reg._id)
    });
    const current = await ensureReportCardDocument(reg);
    res.json({ application: applicantView(reg, current) });
  } catch (err) {
    console.error('[applicant.js] message', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// After supplying what admissions asked for, the applicant explicitly sends the
// application back to the queue. Uploading a new file alone does not silently
// move the status, so staff never see a changed record without a resubmission.
router.post('/application/resubmit', requireApplicant, async (req, res) => {
  try {
    const reg = req.registration;
    if (reg.status !== 'additional_info_required') {
      return res.status(409).json({ error: 'This application is not waiting for more information.' });
    }
    const document = await ensureReportCardDocument(reg);
    if (!document) {
      return res.status(400).json({ error: 'Upload your previous academic year’s report card before resubmitting.', code: 'report_card_required' });
    }
    reg.status = 'pending';
    reg.submittedAt = reg.submittedAt || new Date();
    reg.admissionsMessageToApplicant = '';
    reg.outstandingRequirements = [];
    reg.reviewedAt = null;
    reg.updatedAt = new Date();
    await reg.save();
    const { notifyAdmins } = require('../ws');
    notifyAdmins?.(reg.schoolId, {
      type: 'registration',
      message: `${reg.studentInfo.fullName} resubmitted their application`,
      from: 'registrar'
    });
    const current = await ensureReportCardDocument(reg);
    res.json({ application: applicantView(reg, current) });
  } catch (err) {
    console.error('[applicant.js] resubmit', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The rejection notice must be read before deletion. Clicking OK in the portal
// calls this route, which removes the applicant credentials and the guardian
// account created for this registration.
router.post('/application/acknowledge-rejection', requireApplicant, async (req, res) => {
  try {
    const reg = req.registration;
    if (reg.status !== 'rejected') {
      return res.status(409).json({ error: 'This application has not been rejected.' });
    }
    const result = await deleteRejectedRegistrationAccounts(reg, 'applicant');
    await logAudit({
      schoolId: reg.schoolId, actorType: 'applicant', actorId: String(reg._id),
      action: 'registration_accounts_deleted', targetType: 'registration', targetId: String(reg._id),
      details: { deletedBy: 'applicant', parentsDeleted: result.parentsDeleted }
    }).catch(() => {});
    res.json({ ok: true, alreadyDeleted: result.alreadyDeleted });
  } catch (err) {
    console.error('[applicant.js] acknowledge rejection', err);
    res.status(err.status || 500).json({ error: err.status ? err.message : 'Server error' });
  }
});

router.use((err, req, res, next) => {
  const uploadError = describeUploadError(err, DOC_MB);
  if (!uploadError) return next(err);
  res.status(413).json({ error: uploadError });
});

module.exports = router;
