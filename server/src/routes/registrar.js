const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const crypto = require('crypto');
const mongoose = require('mongoose');
const {
  School, Student, Parent, Registration, Payment, SchoolPaymentSettings, Admin
} = require('../models');
const { requireAdmin, isRegistrar, isDirector, requireRegistrarEdit } = require('../middleware/auth');
const { makeUploader } = require('../utils/upload');
const { DOC_MB, describeUploadError } = require('../utils/uploadLimits');
const { extractFromText } = require('../services/receiptExtractor');
const { fingerprintFile, hamming, PHASH_DISTANCE } = require('../services/receiptDedupe');
const { logAudit } = require('../services/audit');
const {
  getCurrentAcademicYear, getRegistrationAcademicYear, registrationClosedMessage,
  ensureStudentEnrollment
} = require('../services/academicYear');
const { sendEmail, sendWelcomeWithCredentials, appUrl } = require('../utils/mailer');
const {
  attachReportCard, ensureReportCardDocument, linkDocumentToStudent, serializeDocument
} = require('../services/applicationDocuments');
const { resolveStoredDocument } = require('../utils/documentStorage');

// One cap covers photos and scans together, so it is set to the document ceiling;
// the public form checks the smaller photo limit in the browser first.
const { upload: regUpload } = makeUploader('registrations', ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx'], DOC_MB);
const { upload: receiptUpload } = makeUploader('receipts', ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf'], DOC_MB);

const SENSITIVE_EXCLUDE = '-passwordHash -parentPasswordHash -resetToken -resetTokenExpiry';

// Multi-part fields for the registration wizard (photos + report card + Fayda ID files).
const WIZARD_UPLOAD = regUpload.fields([
  { name: 'studentPhoto', maxCount: 1 },
  { name: 'reportCard', maxCount: 1 },
  { name: 'parentPhoto', maxCount: 1 },
  { name: 'studentFayda', maxCount: 1 },
  { name: 'parentFayda', maxCount: 1 }
]);

// Derive a short school ID prefix from its name against a configured override.
// The generators themselves live in utils/accountIds.js because the registrar's
// own enrollment form (routes/admin.js) mints the same identifiers.
const {
  generateStudentId, generateUniqueUsername, splitName,
  generateApplicantUsername, generateApplicationNumber
} = require('../utils/accountIds');

function bodyStr(v) { return typeof v === 'string' ? v : ''; }

// The applicant's username must be unique across every sign-in name in the
// school, not just other applications: the unified login checks admin, student,
// parent and applicant in turn, so a collision would send someone to the wrong
// account.
async function uniqueApplicantUsername(schoolId, fullName) {
  const { firstName, lastName } = splitName(fullName, 'Applicant');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = await generateApplicantUsername(schoolId, firstName, lastName);
    const [admin, student, parent, reg] = await Promise.all([
      Admin.exists({ schoolId, username: candidate }),
      Student.exists({ schoolId, $or: [{ studentId: candidate }, { loginUsername: candidate }] }),
      Parent.exists({ schoolId, username: candidate }),
      Registration.exists({ schoolId, applicantUsername: candidate })
    ]);
    if (!admin && !student && !parent && !reg) return candidate;
  }
  return `Applicant${crypto.randomBytes(4).toString('hex')}`;
}

// Parent usernames share the same sign-in namespace as applicants, students and
// staff. generateUniqueUsername only checks Parent rows, so verify the other
// portals too before handing the guardian their credentials.
async function uniqueParentUsername(schoolId, fullName) {
  const { firstName, lastName } = splitName(fullName, 'Parent');
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const candidate = attempt < 12
      ? await generateUniqueUsername(schoolId, firstName, lastName)
      : `Parent${crypto.randomBytes(4).toString('hex')}`;
    const [admin, student, reg] = await Promise.all([
      Admin.exists({ schoolId, username: candidate }),
      Student.exists({ schoolId, $or: [{ studentId: candidate }, { loginUsername: candidate }] }),
      Registration.exists({ schoolId, applicantUsername: candidate })
    ]);
    if (!admin && !student && !reg) return candidate;
  }
  return `Parent${crypto.randomBytes(6).toString('hex')}`;
}

async function uniqueApplicationNumber(schoolId) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const candidate = await generateApplicationNumber(schoolId);
    if (!(await Registration.exists({ applicationNumber: candidate }))) return candidate;
  }
  return `APP-${Date.now().toString(36).toUpperCase()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
}

// Staff can start a conversation; applicant replies are appended only after
// the first staff message exists (enforced in routes/applicant.js).
function pushAdmissionsMessage(reg, {
  kind = 'message', body = '', items = [], senderName = '', senderRole = 'registrar'
}) {
  const next = {
    kind,
    body,
    items: Array.isArray(items) ? items.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 12) : [],
    senderName: senderName || 'Admissions office',
    senderRole: senderRole === 'applicant' ? 'applicant' : 'registrar',
    createdAt: new Date()
  };
  reg.admissionsMessages = [...(reg.admissionsMessages || []), next].slice(-100);
  return reg.admissionsMessages[reg.admissionsMessages.length - 1];
}

// Never send an applicant their own password hash, reset secret or the school's
// internal admissions notes. Registration details include Fayda IDs, photos and
// a receipt, so staff reads and the applicant-facing portal must stay separate.
function publicRegistration(reg) {
  if (!reg) return null;
  const data = reg.toObject ? reg.toObject() : { ...reg };
  delete data.passwordHash;
  delete data.parentPasswordHash;
  delete data.applicantToken;
  delete data.resetToken;
  delete data.resetTokenExpiry;
  delete data.admissionsNotes;
  return data;
}

async function upsertSettings(schoolId, data, actorId) {
  const doc = {
    mode: data.mode || 'optional',
    amount: Number(data.amount) || 0,
    currency: data.currency || 'ETB',
    receiptRequired: data.receiptRequired !== undefined ? !!data.receiptRequired : true,
    accountNumber: bodyStr(data.accountNumber),
    mobileBanking: bodyStr(data.mobileBanking),
    telebirr: bodyStr(data.telebirr),
    cbeBirr: bodyStr(data.cbeBirr),
    bankAccount: bodyStr(data.bankAccount),
    merchantAppId: bodyStr(data.merchantAppId),
    merchantShortcode: bodyStr(data.merchantShortcode),
    accountPrefix: bodyStr(data.accountPrefix),
    updatedBy: actorId || '',
    updatedAt: new Date()
  };
  return SchoolPaymentSettings.findOneAndUpdate(
    { schoolId },
    { $set: doc },
    { upsert: true, returnDocument: 'after' }
  );
}

// ---------- Public: payment settings for the registration wizard ----------
router.get('/settings/:schoolId', async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.schoolId)) return res.status(400).json({ error: 'Invalid school.' });
    const school = await School.findById(req.params.schoolId).select('name trial');
    if (!school) return res.status(404).json({ error: 'School not found' });
    const settings = await SchoolPaymentSettings.findOne({ schoolId: req.params.schoolId });
    const currentYear = await getCurrentAcademicYear(req.params.schoolId);
    const registrationYear = currentYear && currentYear.status === 'current' ? currentYear : null;
    res.json({
      school,
      currentAcademicYear: currentYear ? {
        _id: String(currentYear._id), name: currentYear.name,
        startDate: currentYear.startDate, endDate: currentYear.endDate,
        status: currentYear.status
      } : null,
      registrationAcademicYear: registrationYear ? {
        _id: String(registrationYear._id), name: registrationYear.name,
        startDate: registrationYear.startDate, endDate: registrationYear.endDate
      } : null,
      registrationAvailable: !!registrationYear,
      registrationUnavailableMessage: registrationYear ? '' : registrationClosedMessage(),
      settings: settings ? {
        mode: settings.mode, amount: settings.amount, currency: settings.currency,
        receiptRequired: settings.receiptRequired, accountNumber: settings.accountNumber,
        mobileBanking: settings.mobileBanking, telebirr: settings.telebirr,
        cbeBirr: settings.cbeBirr, bankAccount: settings.bankAccount
      } : { mode: 'optional', amount: 0, currency: 'ETB', receiptRequired: true }
    });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Public: registration wizard ----------
// Start (or resume) a registration and save progress from any step.
router.post('/registration', WIZARD_UPLOAD, async (req, res) => {
  try {
    const { schoolId, existingId, step, grade, section, stream, academicYear, studentInfo, parentInfo } = req.body || {};
    if (!mongoose.isValidObjectId(schoolId)) return res.status(400).json({ error: 'Invalid school.' });
    const school = await School.findById(schoolId);
    if (!school) return res.status(404).json({ error: 'School not found' });

    // New registrations are only accepted while a single academic year is
    // explicitly active. The year is assigned by the server; a value posted by
    // the browser is checked for staleness but never trusted.
    const registrationYear = await getRegistrationAcademicYear(schoolId);
    if (!registrationYear) {
      return res.status(409).json({
        error: registrationClosedMessage(),
        code: 'no_current_academic_year'
      });
    }
    const postedYear = bodyStr(academicYear);
    if (postedYear && postedYear !== registrationYear.name) {
      return res.status(409).json({
        error: `The academic year changed while you were filling the form. The current year is now ${registrationYear.name}. Refresh the form to continue.`,
        code: 'stale_academic_year',
        currentAcademicYear: registrationYear.name
      });
    }

    const files = req.files || {};
    const photo = files.studentPhoto && files.studentPhoto[0];
    const reportCard = files.reportCard && files.reportCard[0];
    const parentPhoto = files.parentPhoto && files.parentPhoto[0];
    const studentFayda = files.studentFayda && files.studentFayda[0];
    const parentFayda = files.parentFayda && files.parentFayda[0];

    let reg = null;
    if (existingId) {
      reg = await Registration.findById(existingId);
      // The wizard resumes with the token issued when it started; without it
      // anyone could hijack another applicant's in-progress registration.
      if (reg) {
        const token = bodyStr(req.body && req.body.applicantToken);
        if (!reg.applicantToken || token !== reg.applicantToken) {
          return res.status(403).json({ error: 'Invalid or expired registration session. Please restart the registration form.' });
        }
        // reg.schoolId is an ObjectId while schoolId arrives as a JSON string,
        // so this must compare string forms — a strict !== would always fail.
        if (String(reg.schoolId) !== String(schoolId)) {
          return res.status(403).json({ error: 'This application belongs to a different school. Choose the school you started with, or start a new application.', code: 'school_mismatch' });
        }
        if (reg.academicYear && reg.academicYear !== registrationYear.name) {
          return res.status(409).json({
            error: `This application was started for ${reg.academicYear}, but the current academic year is now ${registrationYear.name}. Please restart the registration form.`,
            code: 'stale_academic_year',
            currentAcademicYear: registrationYear.name
          });
        }
      }
    }
    if (!reg) {
      reg = await Registration.create({
        schoolId,
        status: 'incomplete',
        step: 1,
        academicYear: registrationYear.name,
        applicantToken: crypto.randomBytes(24).toString('hex')
      });
    }
    if (reg.status !== 'incomplete') {
      return res.status(400).json({ error: 'This registration has already been submitted.' });
    }

    // Step 1 - student
    const sInfo = reg.studentInfo || {};
    if (studentInfo) {
      for (const k of ['fullName', 'age', 'email', 'phone', 'faydaId']) {
        if (studentInfo[k] !== undefined) sInfo[k] = studentInfo[k];
      }
      if (photo) sInfo.photoPath = '/uploads/registrations/' + photo.filename;
      if (studentFayda) sInfo.faydaIdPath = '/uploads/registrations/' + studentFayda.filename;
    }
    if (grade) reg.grade = parseInt(grade);
    if (section) reg.section = section;
    if (stream) reg.stream = stream;
    // The authoritative year is never taken from the request. This also repairs
    // a draft that lost its year before the guard was introduced.
    reg.academicYear = registrationYear.name;

    // Step 2 - parent
    const pInfo = reg.parentInfo || {};
    if (parentInfo) {
      for (const k of ['fullName', 'age', 'phone', 'faydaId', 'email', 'occupation']) {
        if (parentInfo[k] !== undefined) pInfo[k] = parentInfo[k];
      }
      if (parentPhoto) pInfo.photoPath = '/uploads/registrations/' + parentPhoto.filename;
      if (parentFayda) pInfo.faydaIdPath = '/uploads/registrations/' + parentFayda.filename;
    }

    reg.studentInfo = sInfo;
    reg.parentInfo = pInfo;
    // Only advance progress when the client says so — file-only uploads (photo /
    // report card / Fayda) must never reset a wizard that is already past step 1.
    if (step !== undefined) reg.step = parseInt(step) || reg.step;
    await reg.save();

    // The report card is a real upload, not a filename in a form. It is
    // signature-checked, moved into private application storage and linked by
    // document id. Replacing it supersedes the previous row, preserving history.
    if (reportCard) {
      const attached = await attachReportCard(reg, reportCard, { uploadedBy: 'applicant' });
      if (attached.error) {
        return res.status(attached.status || 400).json({ error: attached.error });
      }
    }

    // The applicant token is returned only to the browser that started the
    // wizard, and is required by every later step.
    res.json({ registration: publicRegistration(reg), applicantToken: reg.applicantToken });
  } catch (err) {
    console.error('[registrar.js] registration save', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Public: upload receipt + duplicate detection ----------
// Applicants are not logged in, so this endpoint cannot require auth. It is
// gated on the per-registration applicantToken instead, and it can never mark
// the payment as paid — that is the registrar's call. The client previously
// sent `paid: true` and had its own value written straight to the database,
// which let anyone self-approve a registration and bypass the school's fee.
router.post('/registration/:id/payment', receiptUpload.single('receipt'), async (req, res) => {
  try {
    const reg = await Registration.findById(req.params.id);
    if (!reg) return res.status(404).json({ error: 'Registration not found' });

    const token = bodyStr(req.body && req.body.applicantToken);
    if (!reg.applicantToken || token !== reg.applicantToken) {
      return res.status(403).json({ error: 'Invalid or expired registration session. Please restart the registration form.' });
    }
    if (reg.status === 'approved' || reg.status === 'rejected') {
      return res.status(400).json({ error: 'This registration has already been reviewed.' });
    }
    return await recordPayment(req, res, reg);
  } catch (err) {
    console.error('[registrar.js] receipt upload', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// The registrar never holds the applicant's token, so receipt upload for a
// pending registration is also exposed behind a normal staff session. It shares
// the exact same handler so duplicate detection cannot be bypassed.
router.post('/registrations/:id/receipt', requireAdmin, requireRegistrarEdit, receiptUpload.single('receipt'), async (req, res) => {
  try {
    const reg = await Registration.findById(req.params.id);
    if (!reg) return res.status(404).json({ error: 'Registration not found' });
    // ObjectId vs session string — compare as strings (see the wizard PUT).
    if (String(reg.schoolId) !== String(req.session.school_id)) return res.status(403).json({ error: 'Not your school.' });
    return await recordPayment(req, res, reg);
  } catch (err) {
    console.error('[registrar.js] staff receipt upload', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Cross-checks a receipt against every other registration and recorded payment
// in the same school. Returns { duplicateOf, byImage } when either the reference
// text or the image fingerprints (byte hash / perceptual hash) already appear
// somewhere else. School-scoped so another tenant's colliding data cannot block
// a legitimate applicant.
async function findDuplicateReceipt(reg) {
  const ref = reg.payment.reference;
  const { receiptSha256: sha, receiptPhash: phash } = reg.payment;

  if (ref) {
    const dupReg = await Registration.findOne({
      _id: { $ne: reg._id }, schoolId: reg.schoolId,
      $or: [{ 'payment.reference': ref }, { 'payment.receiptExtracted.reference': ref }]
    }).select('_id');
    if (dupReg) return { duplicateOf: String(dupReg._id), byImage: false };

    const dupPay = await Payment.findOne({
      schoolId: reg.schoolId, reference: ref
    }).select('_id');
    if (dupPay) return { duplicateOf: `payment:${String(dupPay._id)}`, byImage: false };
  }

  if (sha) {
    const dupReg = await Registration.findOne({
      _id: { $ne: reg._id }, schoolId: reg.schoolId, 'payment.receiptSha256': sha
    }).select('_id');
    if (dupReg) return { duplicateOf: String(dupReg._id), byImage: true };

    const dupPay = await Payment.findOne({
      schoolId: reg.schoolId, 'receipt.sha256': sha
    }).select('_id');
    if (dupPay) return { duplicateOf: `payment:${String(dupPay._id)}`, byImage: true };
  }

  if (phash) {
    // A perceptual hash cannot be indexed, so compare against this school's
    // receipts by Hamming distance. Schools hold at most a few hundred.
    const candRegs = await Registration.find({
      _id: { $ne: reg._id }, schoolId: reg.schoolId, 'payment.receiptPhash': { $ne: '' }
    }).select('_id payment.receiptPhash').limit(500);
    const nearReg = candRegs.find((r) => hamming(r.payment.receiptPhash, phash) <= PHASH_DISTANCE);
    if (nearReg) return { duplicateOf: String(nearReg._id), byImage: true };

    const candPays = await Payment.find({
      schoolId: reg.schoolId, 'receipt.phash': { $ne: '' }
    }).select('_id receipt.phash').limit(500);
    const nearPay = candPays.find((p) => hamming(p.receipt.phash, phash) <= PHASH_DISTANCE);
    if (nearPay) return { duplicateOf: `payment:${String(nearPay._id)}`, byImage: true };
  }

  return null;
}

async function recordPayment(req, res, reg) {
  const { method, rawText, reference } = req.body || {};
  const file = req.file;
  if (!reg.payment) reg.payment = {};

  if (method) reg.payment.method = bodyStr(method);
  if (file) {
    reg.payment.receiptPath = '/uploads/receipts/' + file.filename;
    reg.payment.receiptFileName = file.originalname || '';
    // Fingerprint the picture itself: the byte hash catches the identical file,
    // the perceptual hash catches a re-encoded screenshot of the same card.
    try {
      const fp = await fingerprintFile(file.path, file.originalname || file.filename);
      reg.payment.receiptSha256 = fp.sha256;
      reg.payment.receiptPhash = fp.phash;
    } catch (err) {
      console.error('[registrar.js] receipt fingerprint', err);
    }
  }
  if (rawText) {
    reg.payment.receiptRawText = rawText;
    const extracted = extractFromText(rawText);
    reg.payment.receiptExtracted = extracted || {};
    reg.payment.reference = (extracted && extracted.reference) || bodyStr(reference) || '';
  } else if (reference) {
    reg.payment.reference = bodyStr(reference);
  }

  // One receipt = one student only. Match on the reference text *and* on the
  // image fingerprints, so a reused card is caught even when its text was not
  // readable or the reference was altered.
  const dup = await findDuplicateReceipt(reg);
  if (dup) {
    reg.payment.duplicate = true;
    reg.payment.duplicateOf = dup.duplicateOf;
    await reg.save();
    return res.status(409).json({
      error: dup.byImage
        ? 'This receipt image has already been used for another student or payment. One receipt can only be used once.'
        : 'This receipt has already been used for another student or payment. One receipt can only be used once.',
      duplicate: true,
      receiptImageDuplicate: dup.byImage,
      duplicateOf: reg.payment.duplicateOf
    });
  }
  reg.payment.duplicate = false;
  reg.payment.duplicateOf = '';

  // The amount the school actually asked for comes from its own settings —
  // never from a number parsed out of applicant-supplied receipt text.
  const settings = await SchoolPaymentSettings.findOne({ schoolId: reg.schoolId });
  reg.payment.required = settings ? settings.mode !== 'free' : true;
  if (settings && settings.mode === 'free') {
    reg.payment.amount = 0;
    reg.payment.verified = true;
    reg.payment.paid = true;
    reg.payment.verifiedBy = 'school (free admission)';
    reg.payment.verifiedAt = new Date();
  } else if (settings) {
    reg.payment.amount = settings.amount || 0;
  }

  // A receipt on file means the payment is *submitted*, not paid.
  if (reg.payment.receiptPath && !reg.payment.verified) {
    reg.payment.paid = false;
  }

  await reg.save();
  res.json({
    registration: publicRegistration(reg),
    needsText: !!(file && !rawText),
    pendingVerification: !reg.payment.verified
  });
}

// ---------- Public: submit for review ----------
router.post('/registration/:id/submit', async (req, res) => {
  try {
    const reg = await Registration.findById(req.params.id);
    if (!reg) return res.status(404).json({ error: 'Registration not found' });
    const token = bodyStr(req.body && req.body.applicantToken);
    if (!reg.applicantToken || token !== reg.applicantToken) {
      return res.status(403).json({ error: 'Invalid or expired registration session. Please restart the registration form.' });
    }

    // A retry after a network interruption must not create a second account or
    // re-display a password. Return the already-submitted application safely.
    if (reg.submittedAt) {
      return res.json({
        registration: publicRegistration(reg),
        alreadySubmitted: true,
        credentials: null,
        parentCredentials: null,
        email: reg.applicantCredentialsEmail || null,
        parentEmail: reg.parentCredentialsEmail || null
      });
    }

    const currentYear = await getRegistrationAcademicYear(reg.schoolId);
    if (!currentYear) {
      return res.status(409).json({ error: registrationClosedMessage(), code: 'no_current_academic_year' });
    }
    if (reg.academicYear !== currentYear.name) {
      return res.status(409).json({
        error: `This application was started for ${reg.academicYear || 'a previous academic year'}, but the current academic year is ${currentYear.name}. It cannot be submitted against a different year.`,
        code: 'stale_academic_year',
        currentAcademicYear: currentYear.name
      });
    }
    if (!reg.studentInfo.fullName || !reg.parentInfo.fullName) {
      return res.status(400).json({ error: 'Complete Step 1 (Student) and Step 2 (Parent) first.' });
    }
    if (!reg.studentInfo.email) return res.status(400).json({ error: 'A student email is required so the school can send the login details after approval.' });

    // The previous-year report card is required. A draft created before this
    // feature can still submit if its original file is still on disk; it is
    // adopted into private storage once, never re-uploaded by the applicant.
    const reportCard = await ensureReportCardDocument(reg);
    if (!reportCard) {
      return res.status(400).json({
        error: 'Upload your previous academic year’s report card before submitting.',
        code: 'report_card_required'
      });
    }

    const settings = await SchoolPaymentSettings.findOne({ schoolId: reg.schoolId });
    const mode = settings ? settings.mode : 'optional';
    if (mode === 'required' && !reg.payment.receiptPath) {
      return res.status(400).json({ error: 'This school requires payment. Upload a receipt to continue.' });
    }
    if (mode === 'required' && !reg.payment.reference && (!reg.payment.receiptExtracted || !reg.payment.receiptExtracted.reference)) {
      reg.status = 'incomplete';
      await reg.save();
      return res.status(400).json({ error: 'Receipt could not be verified. Please enter the reference manually.' });
    }
    if (reg.payment.duplicate) {
      return res.status(409).json({ error: 'The uploaded receipt was already used for another student. Please upload a different receipt.' });
    }

    // The applicant account is created here, before email is attempted, so a
    // mail outage can never leave them without a way to sign in. Only the hash
    // is persisted; the one-time plaintext is returned in this response and
    // never written to logs or stored anywhere.
    let applicantUsername = reg.applicantUsername || '';
    let initialPassword = null;
    let passwordHash = reg.passwordHash || '';
    if (!applicantUsername) {
      applicantUsername = await uniqueApplicantUsername(reg.schoolId, reg.studentInfo.fullName);
    }
    if (!passwordHash) {
      initialPassword = crypto.randomBytes(9).toString('base64url');
      passwordHash = await bcrypt.hash(initialPassword, 10);
    }
    const applicationNumber = reg.applicationNumber || await uniqueApplicationNumber(reg.schoolId);
    const submittedAt = new Date();

    // Atomic claim: two simultaneous submissions cannot both create an account.
    let submitted = null;
    let lastError = null;
    for (let attempt = 0; attempt < 3 && !submitted; attempt += 1) {
      try {
        submitted = await Registration.findOneAndUpdate(
          { _id: reg._id, status: 'incomplete', submittedAt: null },
          {
            $set: {
              status: 'pending',
              submittedAt,
              updatedAt: submittedAt,
              applicantUsername,
              passwordHash,
              applicationNumber,
              reportCardDocument: reportCard._id
            }
          },
          { returnDocument: 'after' }
        );
      } catch (err) {
        lastError = err;
        // Username raced another applicant: choose a fresh one and retry.
        if (err && err.code === 11000) {
          applicantUsername = await uniqueApplicantUsername(reg.schoolId, reg.studentInfo.fullName);
          if (!reg.applicantUsername && initialPassword) {
            // Keep the same password; only the username collided.
          }
          continue;
        }
        throw err;
      }
    }
    if (!submitted) {
      const current = await Registration.findById(reg._id);
      if (current && current.submittedAt) {
        return res.json({
          registration: publicRegistration(current),
          alreadySubmitted: true,
          credentials: null,
          parentCredentials: null,
          email: current.applicantCredentialsEmail || null,
          parentEmail: current.parentCredentialsEmail || null
        });
      }
      if (lastError) throw lastError;
      return res.status(409).json({ error: 'This application was submitted in another tab. Refresh to see its status.' });
    }

    // Create the family account now, at request time, so the guardian receives
    // their sign-in details immediately instead of waiting for approval. The
    // student is linked to this same account when the registrar approves it.
    let parentAccount = null;
    let parentUsername = submitted.parentUsername || '';
    let parentPassword = null;
    let parentSetupError = '';
    try {
      parentAccount = await Parent.findOne({ schoolId: submitted.schoolId, registrationId: submitted._id });
      if (parentAccount) {
        parentUsername = parentAccount.username;
      } else {
        const parentName = submitted.parentInfo.fullName || submitted.studentInfo.fullName || 'Parent';
        parentPassword = crypto.randomBytes(9).toString('base64url');
        const parentPasswordHash = await bcrypt.hash(parentPassword, 10);
        for (let attempt = 0; attempt < 3 && !parentAccount; attempt += 1) {
          parentUsername = await uniqueParentUsername(submitted.schoolId, parentName);
          try {
            parentAccount = await Parent.create({
              schoolId: submitted.schoolId,
              username: parentUsername,
              fullName: parentName,
              passwordHash: parentPasswordHash,
              email: submitted.parentInfo.email || '',
              phone: submitted.parentInfo.phone || '',
              age: submitted.parentInfo.age || null,
              faydaId: submitted.parentInfo.faydaId || '',
              faydaIdPath: submitted.parentInfo.faydaIdPath || '',
              profileImage: submitted.parentInfo.photoPath || '',
              occupation: submitted.parentInfo.occupation || '',
              studentIds: [],
              registrationId: submitted._id,
              mustChangePassword: true
            });
          } catch (err) {
            // Username raced another account: try a fresh one, same password.
            if (err && err.code === 11000 && attempt < 2) continue;
            throw err;
          }
        }
        if (parentAccount) {
          submitted.parentUsername = parentUsername;
          submitted.parentPasswordHash = parentPasswordHash;
        }
      }
    } catch (err) {
      parentSetupError = err.message || 'The family account could not be created.';
      console.error('[registrar.js] parent account creation failed:', err.message);
    }

    // Email is a notification, never the account itself. Its real outcome is
    // recorded so the confirmation screen can tell the truth.
    const email = { to: submitted.studentInfo.email || '', sent: false, error: '', status: 'failed' };
    try {
      const result = await sendWelcomeWithCredentials({
        to: submitted.studentInfo.email,
        fullName: submitted.studentInfo.fullName,
        username: applicantUsername,
        password: initialPassword || 'the password you already use for this account',
        portal: 'Applicant Portal (pending registration)',
        appUrlBase: process.env.APP_URL || 'http://localhost:8080'
      });
      if (result.sent) {
        email.sent = true;
        email.status = 'sent';
      } else if (result.error) {
        email.sent = false;
        email.error = result.error;
        email.status = 'failed';
      } else {
        // No SMTP configured: the provider never accepted it, so we must not
        // claim delivery. The credentials are still shown on screen.
        email.sent = false;
        email.error = 'This server has no email delivery configured.';
        email.status = 'unknown';
      }
    } catch (err) {
      email.sent = false;
      email.error = err.message || 'Email delivery failed.';
      email.status = 'failed';
      console.error('[registrar.js] applicant credential email failed:', err.message);
    }

    const parentEmail = {
      to: submitted.parentInfo.email || '',
      sent: false,
      error: '',
      status: 'failed'
    };
    if (parentSetupError) {
      parentEmail.error = parentSetupError;
    } else if (!parentAccount || !parentPassword) {
      parentEmail.error = 'The family account already existed; credentials were not reissued.';
      parentEmail.status = 'unknown';
    } else if (!parentEmail.to) {
      parentEmail.error = 'No guardian email on file.';
    } else {
      try {
        const result = await sendWelcomeWithCredentials({
          to: parentEmail.to,
          fullName: submitted.parentInfo.fullName || submitted.studentInfo.fullName || 'Parent',
          username: parentUsername,
          password: parentPassword,
          portal: 'Family (Parent) Portal',
          appUrlBase: process.env.APP_URL || 'http://localhost:8080'
        });
        if (result.sent) {
          parentEmail.sent = true;
          parentEmail.status = 'sent';
        } else if (result.error) {
          parentEmail.error = result.error;
          parentEmail.status = 'failed';
        } else {
          parentEmail.error = 'This server has no email delivery configured.';
          parentEmail.status = 'unknown';
        }
      } catch (err) {
        parentEmail.error = err.message || 'Email delivery failed.';
        parentEmail.status = 'failed';
        console.error('[registrar.js] parent credential email failed:', err.message);
      }
    }

    submitted.applicantCredentialsEmail = {
      to: email.to,
      sent: email.sent,
      error: email.error,
      status: email.status,
      attemptedAt: new Date()
    };
    submitted.parentCredentialsEmail = {
      to: parentEmail.to,
      sent: parentEmail.sent,
      error: parentEmail.error,
      status: parentEmail.status,
      attemptedAt: new Date()
    };
    await submitted.save();

    const { notifyAdmins } = require('../ws');
    notifyAdmins?.(submitted.schoolId, { type: 'registration', message: `New registration request from ${submitted.studentInfo.fullName}`, from: 'registrar' });

    res.json({
      registration: publicRegistration(submitted),
      // Displayed once, by the immediate post-submission screen only.
      credentials: {
        username: applicantUsername,
        password: initialPassword,
        applicationNumber,
        portal: 'Applicant Portal'
      },
      parentCredentials: parentAccount && parentPassword ? {
        username: parentUsername,
        password: parentPassword,
        portal: 'Family Portal'
      } : null,
      email,
      parentEmail
    });
  } catch (err) {
    console.error('[registrar.js] submit', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Applicants may read back their own registration (to resume the wizard), but
// only with the token. Registration details include Fayda IDs, photos and a
// receipt, so this must not be a public lookup.
router.get('/registration/:id', async (req, res) => {
  try {
    const reg = await Registration.findById(req.params.id);
    if (!reg) return res.status(404).json({ error: 'Registration not found' });
    const token = bodyStr(req.query.applicantToken);
    if (!reg.applicantToken || token !== reg.applicantToken) {
      return res.status(403).json({ error: 'Not found' });
    }
    res.json({ registration: publicRegistration(reg), applicantToken: reg.applicantToken });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Registrar: review queue ----------
// Reads are open to the director for oversight; every decision below is a write
// and is gated by requireRegistrarEdit, so the director is read-only here.
function registrarOnly(req, res, next) {
  if (!isRegistrar(req.session) && !isDirector(req.session)) {
    return res.status(403).json({ error: 'Forbidden. Registrar access required.' });
  }
  next();
}

router.get('/registrations', requireAdmin, registrarOnly, async (req, res) => {
  try {
    const { status } = req.query;
    const filter = { schoolId: req.session.school_id };
    if (status && status !== 'all') filter.status = status;
    const registrations = await Registration.find(filter).sort({ createdAt: -1 }).select(SENSITIVE_EXCLUDE).limit(200);
    res.json({ registrations });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/registrations/:id', requireAdmin, registrarOnly, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    const document = await ensureReportCardDocument(reg);
    res.json({ registration: publicRegistration(reg), reportCard: serializeDocument(document) });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Registrar: previous-year report card ----------
// The raw file is never exposed by the static upload handler. This endpoint is
// the only staff route to it and always proves the caller belongs to the same
// school as the application.
router.get('/registrations/:id/report-card', requireAdmin, registrarOnly, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    const document = await ensureReportCardDocument(reg);
    if (!document) return res.status(404).json({ error: 'No previous-year report card is on file.' });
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
    console.error('[registrar.js] report-card', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Review decision on the document itself (separate from the application status,
// so admissions can ask for a clearer scan without rejecting the applicant).
router.patch('/registrations/:id/report-card', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    const document = await ensureReportCardDocument(reg);
    if (!document) return res.status(404).json({ error: 'No previous-year report card is on file.' });
    const reviewStatus = bodyStr(req.body.reviewStatus);
    if (!['pending', 'verified', 'rejected', 'replacement_requested'].includes(reviewStatus)) {
      return res.status(400).json({ error: 'Choose a valid document review decision.' });
    }
    document.reviewStatus = reviewStatus;
    document.reviewNotes = bodyStr(req.body.reviewNotes).slice(0, 1000);
    document.reviewedBy = req.session.full_name || req.session.username || String(req.session.admin_id);
    document.reviewedAt = new Date();
    await document.save();
    await logAudit({
      schoolId: reg.schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'application_document_review', targetType: 'registration', targetId: String(reg._id),
      details: { documentId: String(document._id), reviewStatus }
    });
    res.json({ reportCard: serializeDocument(document) });
  } catch (err) {
    console.error('[registrar.js] report-card review', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Send an update to the applicant without changing the application status.
// The first message starts the conversation, after which the applicant can
// reply from their pending page.
router.post('/registrations/:id/messages', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    if (!['pending', 'under_review', 'additional_info_required'].includes(reg.status)) {
      return res.status(409).json({ error: 'Updates can only be sent while an application is pending review.' });
    }
    const message = bodyStr(req.body.message).trim().slice(0, 2000);
    if (!message) return res.status(400).json({ error: 'Write a message for the applicant first.' });
    const senderName = req.session.full_name || req.session.username || 'Admissions office';
    pushAdmissionsMessage(reg, { kind: 'message', body: message, senderName });
    reg.updatedAt = new Date();
    await reg.save();
    await logAudit({
      schoolId: reg.schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'registration_message', targetType: 'registration', targetId: String(reg._id),
      details: { kind: 'message' }
    });
    res.json({ registration: publicRegistration(reg) });
  } catch (err) {
    console.error('[registrar.js] message', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Ask the applicant for specific corrections. This deliberately keeps the
// applicant portal open and shows the request verbatim; it does not email
// credentials or reopen the public wizard.
router.post('/registrations/:id/request-info', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    const message = bodyStr(req.body.message).trim().slice(0, 2000);
    if (!message) return res.status(400).json({ error: 'Write what the applicant needs to provide.' });
    const items = Array.isArray(req.body.items)
      ? req.body.items.map((v) => String(v || '').trim()).filter(Boolean).slice(0, 12)
      : [];
    reg.status = 'additional_info_required';
    // The internal note and the applicant-facing message are kept apart on
    // purpose: staff can explain a decision to themselves without leaking it.
    reg.admissionsNotes = message;
    reg.admissionsMessageToApplicant = message;
    reg.outstandingRequirements = items;
    pushAdmissionsMessage(reg, {
      kind: 'request_info',
      body: message,
      items,
      senderName: req.session.full_name || req.session.username || 'Admissions office'
    });
    reg.reviewedBy = req.session.full_name || req.session.username || String(req.session.admin_id);
    reg.reviewedAt = new Date();
    await reg.save();
    if (items.some((item) => /report|document|scan/i.test(item))) {
      const document = await ensureReportCardDocument(reg);
      if (document) {
        document.reviewStatus = 'replacement_requested';
        document.reviewNotes = message;
        document.reviewedBy = reg.reviewedBy;
        document.reviewedAt = reg.reviewedAt;
        await document.save();
      }
    }
    await logAudit({
      schoolId: reg.schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'registration_request_info', targetType: 'registration', targetId: String(reg._id),
      details: { items: items.length }
    });
    res.json({ registration: publicRegistration(reg) });
  } catch (err) {
    console.error('[registrar.js] request-info', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Registrar: verify a submitted receipt ----------
// Replaces the old behaviour where the applicant could assert `paid: true`.
router.post('/registrations/:id/verify-payment', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    if (!reg.payment || !reg.payment.receiptPath) {
      return res.status(400).json({ error: 'There is no receipt on file for this registration.' });
    }
    if (reg.payment.duplicate) {
      return res.status(409).json({ error: 'This receipt is already registered to another applicant and cannot be verified.' });
    }
    reg.payment.paid = true;
    reg.payment.verified = true;
    reg.payment.verifiedBy = req.session.full_name || req.session.username || String(req.session.admin_id);
    reg.payment.verifiedAt = new Date();
    if (req.body && req.body.amount !== undefined) {
      reg.payment.amount = Number(req.body.amount) || 0;
    }
    await reg.save();
    await logAudit({
      schoolId: reg.schoolId, actorType: 'admin', actorId: req.session.admin_id,
      action: 'registration_payment_verify', targetType: 'registration', targetId: String(reg._id),
      details: { amount: reg.payment.amount, reference: reg.payment.reference }
    });
    res.json({ registration: publicRegistration(reg) });
  } catch (err) {
    console.error('[registrar.js] verify-payment', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Registrar: reject ----------
router.post('/registrations/:id/reject', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    if (reg.status === 'approved') {
      return res.status(409).json({ error: 'An approved registration cannot be rejected.' });
    }
    if (reg.status === 'rejected') {
      return res.json({ registration: publicRegistration(reg) });
    }
    const reason = bodyStr(req.body.reason).trim();
    if (!reason) return res.status(400).json({ error: 'Enter the reason for rejecting this application.' });

    reg.status = 'rejected';
    reg.rejectionReason = reason;
    reg.reviewedBy = req.session.full_name || req.session.username || String(req.session.admin_id);
    reg.reviewedAt = new Date();
    await reg.save();

    // Tell both the applicant and the guardian why, and let them know that the
    // accounts stay available only long enough to read and acknowledge this.
    const notices = [
      {
        to: reg.studentInfo.email,
        name: reg.studentInfo.fullName,
        portal: 'Applicant Portal'
      },
      {
        to: reg.parentInfo.email,
        name: reg.parentInfo.fullName || reg.studentInfo.fullName,
        portal: 'Family Portal'
      }
    ].filter((notice) => notice.to);
    for (const notice of notices) {
      await sendEmail({
        to: notice.to,
        subject: 'Your registration was not approved',
        text: `Dear ${notice.name},\n\nWe are sorry to inform you that the registration request for ${reg.studentInfo.fullName} was not approved.\n\nReason: ${reg.rejectionReason}\n\nYou can sign in to the ${notice.portal} to review this decision: ${appUrl()}/login\n\nBoth the applicant and family accounts remain available so you can read this notice. When you click OK in the portal to acknowledge it, both accounts will be permanently deleted. The application record and this reason stay with the school.\n\nPlease contact the school for further information.\n\n- Your School Family`
      });
    }
    await logAudit({ schoolId: reg.schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'registration_reject', targetType: 'registration', targetId: String(reg._id), details: { reason: reg.rejectionReason } });
    res.json({ registration: publicRegistration(reg) });
  } catch (err) {
    console.error('[registrar.js] reject', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/registrations/:id/approve', requireAdmin, registrarOnly, requireRegistrarEdit, async (req, res) => {
  try {
    const reg = await Registration.findOne({ _id: req.params.id, schoolId: req.session.school_id });
    if (!reg) return res.status(404).json({ error: 'Not found' });
    if (reg.status === 'approved') {
      return res.json({
        registration: publicRegistration(reg),
        ok: true,
        alreadyApproved: true,
        student: reg.generated && reg.generated.studentId
          ? { studentId: reg.generated.studentId } : undefined,
        parent: reg.generated && reg.generated.parentUsername
          ? { username: reg.generated.parentUsername } : undefined,
        emails: reg.credentialEmails || null
      });
    }
    if (reg.status === 'rejected') {
      return res.status(409).json({ error: 'This registration was rejected and cannot be approved.' });
    }
    const schoolId = reg.schoolId;
    const approvalYear = await getRegistrationAcademicYear(schoolId);
    if (!approvalYear) {
      return res.status(409).json({ error: registrationClosedMessage(), code: 'no_current_academic_year' });
    }
    if (reg.academicYear !== approvalYear.name) {
      return res.status(409).json({
        error: `This application belongs to ${reg.academicYear || 'a previous academic year'}, but the current academic year is ${approvalYear.name}. It cannot be approved into a different year.`,
        code: 'stale_academic_year',
        currentAcademicYear: approvalYear.name
      });
    }
    const school = await School.findById(schoolId);
    const settings = await SchoolPaymentSettings.findOne({ schoolId });

    // A paid school must have the receipt verified before any account is created
    // or any credentials are emailed — otherwise an approval that is later
    // refused would still have minted accounts and sent mail.
    if (settings && settings.mode !== 'free' && reg.payment && reg.payment.receiptPath && !reg.payment.verified) {
      return res.status(400).json({
        error: 'Verify the uploaded receipt before approving this registration.',
        needsPaymentVerification: true
      });
    }

    // No applicant should reach approval without the previous-year report card,
    // even one submitted before the requirement existed.
    const reportCard = await ensureReportCardDocument(reg);
    if (!reportCard) {
      return res.status(400).json({
        error: 'This application has no previous-year report card on file. Request it before approving.',
        code: 'report_card_required'
      });
    }

    const { firstName, lastName } = splitName(reg.studentInfo.fullName, 'Student');
    const grade = reg.grade || 9;
    if (grade > 10 && !String(reg.stream || '').trim()) {
      return res.status(400).json({ error: 'Choose Natural Science or Social Science before approving a Grade 11 or 12 registration.' });
    }

    // Approval creates several records (student, guardian, payment). Claim the
    // application first so two clicks cannot both pass the status check and mint
    // duplicate accounts. The lease is released on every failure, and the work
    // below reuses any records a previous attempt already created.
    const claimToken = crypto.randomBytes(18).toString('hex');
    const staleBefore = new Date(Date.now() - 10 * 60 * 1000);
    const claimed = await Registration.findOneAndUpdate(
      {
        _id: reg._id,
        schoolId,
        status: { $nin: ['approved', 'rejected'] },
        $or: [
          { approvalClaimToken: '' },
          { approvalClaimToken: null },
          { approvalClaimToken: { $exists: false } },
          { approvalClaimedAt: null },
          { approvalClaimedAt: { $lt: staleBefore } }
        ]
      },
      { $set: { approvalClaimToken: claimToken, approvalClaimedAt: new Date() } },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      const current = await Registration.findOne({ _id: reg._id, schoolId });
      if (current && current.status === 'approved') {
        return res.json({
          registration: publicRegistration(current),
          ok: true,
          alreadyApproved: true,
          student: current.generated && current.generated.studentId
            ? { studentId: current.generated.studentId } : undefined,
          parent: current.generated && current.generated.parentUsername
            ? { username: current.generated.parentUsername } : undefined,
          emails: current.credentialEmails || null
        });
      }
      if (current && current.status === 'rejected') {
        return res.status(409).json({ error: 'This registration was rejected and cannot be approved.' });
      }
      return res.status(409).json({
        error: 'This registration is already being approved. Refresh in a moment to see the result.',
        code: 'approval_in_progress'
      });
    }

    let approvalCompleted = false;
    try {
    // Resume an interrupted approval instead of creating a second student.
    let student = await Student.findOne({ schoolId, registrationId: reg._id });
    let studentWasCreated = false;
    let studentPassword = null;
    if (!student) {
      const studentId = await generateStudentId(schoolId);
      const hasStudentPassword = Boolean(reg.passwordHash);
      // The wizard no longer creates a password: the system generates a random
      // one and emails it with the username once the registrar approves. A legacy
      // draft that still carries its own hash keeps the password the applicant set.
      studentPassword = hasStudentPassword ? null : crypto.randomBytes(9).toString('base64url');
      const passHash = reg.passwordHash || await bcrypt.hash(studentPassword, 10);
      student = await Student.create({
        schoolId,
        studentId,
        firstName,
        lastName,
        passwordHash: passHash,
        sex: 'M',
        age: reg.studentInfo.age || null,
        grade,
        section: reg.section || 'A',
        stream: grade > 10 ? reg.stream : null,
        email: reg.studentInfo.email || '',
        phone: reg.studentInfo.phone || '',
        faydaId: reg.studentInfo.faydaId || '',
        profileImage: reg.studentInfo.photoPath || '',
        faydaIdPath: reg.studentInfo.faydaIdPath || '',
        registrationId: reg._id,
        academicYear: approvalYear.name,
        isVerified: true,
        mustChangePassword: !hasStudentPassword
      });
      studentWasCreated = true;
    }
    // Link the retained admission document to the new student record instead of
    // copying the file, so there is one authoritative copy and one audit trail.
    await linkDocumentToStudent(reg, student);
    await ensureStudentEnrollment({
      schoolId,
      student,
      year: approvalYear,
      source: 'registration',
      notes: 'Created from an approved registration.'
    });
    reg.academicYear = approvalYear.name;

    // Auto-create the Parent account + link.
    // Same splitter as above; falls back to the student's name when the guardian's
    // was left blank, matching the wizard's behaviour.
    const { firstName: pFn, lastName: pLn } = splitName(
      reg.parentInfo.fullName || reg.studentInfo.fullName || 'Parent',
      'Parent'
    );
    let parent = await Parent.findOne({ schoolId, registrationId: reg._id });
    let parentWasCreated = false;
    let parentGenerated = '';
    let parentUsername = parent ? parent.username : '';
    if (!parent) {
      parentUsername = await generateUniqueUsername(schoolId, pFn, pLn);
      const hasParentPassword = Boolean(reg.parentPasswordHash);
      // Parents set their own password when the school asks for one; otherwise
      // they get a generated one and a forced reset. Never ship a shared default.
      parentGenerated = hasParentPassword ? '' : crypto.randomBytes(9).toString('base64url');
      parent = await Parent.create({
        schoolId,
        username: parentUsername,
        fullName: reg.parentInfo.fullName || `${pFn} ${pLn}`.trim(),
        passwordHash: reg.parentPasswordHash || await bcrypt.hash(parentGenerated, 10),
        email: reg.parentInfo.email || '',
        phone: reg.parentInfo.phone || '',
        age: reg.parentInfo.age || null,
        faydaId: reg.parentInfo.faydaId || '',
        faydaIdPath: reg.parentInfo.faydaIdPath || '',
        profileImage: reg.parentInfo.photoPath || '',
        occupation: reg.parentInfo.occupation || '',
        studentIds: [student.studentId],
        registrationId: reg._id,
        mustChangePassword: !hasParentPassword
      });
      parentWasCreated = true;
    } else if (!Array.isArray(parent.studentIds) || !parent.studentIds.includes(student.studentId)) {
      // The guardian account was created when the request was submitted. Link
      // the approved student to that existing family account.
      parent.studentIds = [...(parent.studentIds || []), student.studentId];
      await parent.save();
    }

    // Welcome emails. Each new account gets its own sign-in details; a guardian
    // who chose their own password is told to use it rather than quoted a hash.
    // Best-effort: a mail failure must never roll back an approved registration.
    const portalAppUrl = process.env.APP_URL || 'http://localhost:8080';
    const schoolLabel = school ? school.name : 'our school';
    // Capture the outcome of each send so the registrar is told plainly whether
    // the login details reached the applicant, and why not when they did not.
    const emailResults = {
      student: { to: reg.studentInfo.email || '', sent: false, error: '' },
      parent: { to: reg.parentInfo.email || '', sent: false, error: '' }
    };
    const noteSend = (slot, result) => {
      slot.sent = !!result.sent;
      slot.error = result.sent ? '' : (result.error || 'Not sent — this server has no email delivery configured');
    };
    if (!studentWasCreated) {
      emailResults.student.error = 'Student account already existed; welcome email was not resent';
    } else if (reg.studentInfo.email) {
      noteSend(emailResults.student, await sendWelcomeWithCredentials({
        to: reg.studentInfo.email,
        fullName: `${firstName} ${lastName}`.trim(),
        username: student.studentId,
        password: reg.passwordHash ? 'the password included in your application confirmation email' : studentPassword,
        portal: `Student Portal — ${schoolLabel}`,
        appUrlBase: portalAppUrl
      }));
    } else {
      emailResults.student.error = 'No student email on file';
    }
    if (!parentWasCreated) {
      // The guardian account (and its credential email) was created when the
      // application was submitted. Report that delivery outcome instead of
      // pretending no email was sent at all.
      const delivery = reg.parentCredentialsEmail || {};
      emailResults.parent.sent = delivery.sent === true;
      emailResults.parent.error = delivery.sent
        ? ''
        : (delivery.error || 'Guardian credentials were issued at request, but email delivery was not confirmed.');
    } else if (reg.parentInfo.email) {
      noteSend(emailResults.parent, await sendWelcomeWithCredentials({
        to: reg.parentInfo.email,
        fullName: reg.parentInfo.fullName || `${pFn} ${pLn}`.trim(),
        username: parent.username,
        password: reg.parentPasswordHash ? 'the password included in your application confirmation email' : parentGenerated,
        portal: `Family (Parent) Portal — ${schoolLabel}`,
        appUrlBase: portalAppUrl
      }));
    } else {
      emailResults.parent.error = 'No parent email on file';
    }

    // Record the payment only once the registrar has verified the receipt.
    if (settings && settings.mode === 'free') {
      reg.payment.paid = true;
      reg.payment.verified = true;
      reg.payment.verifiedBy = 'school (free admission)';
      reg.payment.verifiedAt = new Date();
      await reg.save();
    } else if (settings && settings.mode !== 'free' && reg.payment.receiptPath) {
      const paymentExists = await Payment.exists({ schoolId, registrationId: reg._id });
      if (!paymentExists) await Payment.create({
        schoolId,
        registrationId: reg._id,
        amount: (reg.payment.amount || settings.amount || 0),
        currency: settings.currency || 'ETB',
        method: reg.payment.method || 'Receipt',
        reference: reg.payment.reference || ((reg.payment.receiptExtracted || {}).reference || ''),
        senderName: reg.parentInfo.fullName || '',
        receivedAt: new Date(),
        status: 'verified',
        receipt: {
          filePath: reg.payment.receiptPath || '',
          fileName: reg.payment.receiptFileName || '',
          rawText: reg.payment.receiptRawText || '',
          extracted: reg.payment.receiptExtracted || {},
          sha256: reg.payment.receiptSha256 || '',
          phash: reg.payment.receiptPhash || ''
        },
        verifiedBy: reg.payment.verifiedBy || (req.session.full_name || 'registrar'),
        notes: 'Automatically created from approved student registration.'
      });
    }

    reg.status = 'approved';
    reg.approvalClaimToken = '';
    reg.approvalClaimedAt = null;
    reg.reviewedBy = req.session.full_name || req.session.username || String(req.session.admin_id);
    reg.reviewedAt = new Date();
    reg.generated = {
      studentId: student.studentId,
      studentUsername: student.studentId,
      parentUsername: parent.username,
      applicantUsername: reg.applicantUsername || ''
    };
    reg.credentialEmails = {
      student: emailResults.student,
      parent: emailResults.parent,
      sentAt: new Date()
    };
    await reg.save();
    // Clear the lease explicitly rather than relying on the in-memory document's
    // dirty tracking: the claim is worth removing even if it was not modified.
    await Registration.updateOne(
      { _id: reg._id, approvalClaimToken: claimToken },
      { $set: { approvalClaimToken: '', approvalClaimedAt: null } }
    );

    // The audit trail needs to record that an approval happened, not the new
    // account's credentials. Student ids and family usernames are deliberately
    // not persisted in details; the registration target is enough to investigate
    // the event through the authorised admissions record.
    await logAudit({ schoolId, actorType: 'admin', actorId: req.session.admin_id, action: 'registration_approve', targetType: 'registration', targetId: String(reg._id), details: { approved: true } });

    const { notifyParents } = require('../ws');
    try { notifyParents?.(schoolId, { type: 'family', message: `Registration approved for ${firstName} ${lastName}` }); } catch  {}

    approvalCompleted = true;
    res.json({
      registration: publicRegistration(reg),
      student: { studentId: student.studentId },
      parent: { username: parent.username },
      emails: emailResults
    });
    } finally {
      if (!approvalCompleted) {
        await Registration.updateOne(
          { _id: reg._id, approvalClaimToken: claimToken },
          { $set: { approvalClaimToken: '', approvalClaimedAt: null } }
        ).catch(() => {});
      }
    }
  } catch (err) {
    console.error('[registrar.js] approve', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Registrar workspace overview ----------
// Powers the registrar's own dashboard. Scoped to the registrar (plus the
// director for oversight) and never readable by teachers or academics.
router.get('/overview', requireAdmin, registrarOnly, async (req, res) => {
  try {
    const schoolId = req.session.school_id;
    const [pending, incomplete, approved, rejected, students, settings] = await Promise.all([
      Registration.countDocuments({ schoolId, status: 'pending' }),
      Registration.countDocuments({ schoolId, status: 'incomplete' }),
      Registration.countDocuments({ schoolId, status: 'approved' }),
      Registration.countDocuments({ schoolId, status: 'rejected' }),
      Student.countDocuments({ schoolId }),
      SchoolPaymentSettings.findOne({ schoolId }).lean()
    ]);

    // Waiting on the registrar: submitted but the receipt is not verified yet.
    const awaitingPayment = await Registration.countDocuments({
      schoolId,
      status: 'pending',
      'payment.required': true,
      'payment.verified': { $ne: true }
    });

    const recent = await Registration.find({ schoolId })
      .sort({ createdAt: -1 }).limit(8)
      .select('studentInfo.fullName grade section status createdAt payment.verified').lean();

    res.json({
      counts: { pending, incomplete, approved, rejected, awaitingPayment, students },
      paymentMode: settings ? settings.mode : 'optional',
      paymentRequired: settings ? settings.mode !== 'free' : true,
      recent
    });
  } catch (err) {
    console.error('[registrar.js] overview', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- School payment settings ----------
// Reading the settings exposes bank and mobile payment details, so it is not
// left open to every teacher account. The director may read them for oversight;
// only the registrar edits them.
router.get('/payment-settings', requireAdmin, (req, res, next) => {
  if (!isDirector(req.session) && !isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Only directors and registrars can view payment settings.' });
  }
  next();
}, async (req, res) => {
  try {
    const doc = await SchoolPaymentSettings.findOne({ schoolId: req.session.school_id });
    res.json({ settings: doc || null });
  } catch  {
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/payment-settings', requireAdmin, requireRegistrarEdit, async (req, res) => {
  try {
    const doc = await upsertSettings(req.session.school_id, req.body, req.session.admin_id);
    await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'payment_settings_update', targetType: 'school', targetId: String(req.session.school_id) });
    res.json({ settings: doc });
  } catch (err) {
    console.error('[registrar.js] payment-settings', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Director oversight access ----------
// Which pages of this workspace the director may open. The registrar owns the
// choice (they edit it from their Overview page); the director may read it so
// their navigation can be trimmed, but never grant it to themselves. Keys must
// match the nav entries in client/src/components/registrar/RegistrarLayout.jsx.
// 'id-cards' is absent on purpose: the director holds no card permissions on
// the server, so that page can never be opened for them. The dashboard key is
// absent too — the director always keeps the overview page.
const OVERSIGHT_PAGES = [
  'admissions', 'students', 'transfers', 'payment-settings', 'chat', 'family-portal',
  'learning-resources', 'polls', 'absence', 'my-ratings', 'bnexus'
];
// Pages that start off until the registrar turns them on.
const OVERSIGHT_DEFAULTS = { chat: false };

function oversightPages(input) {
  const pages = {};
  for (const key of OVERSIGHT_PAGES) {
    pages[key] = typeof input[key] === 'boolean' ? input[key] : OVERSIGHT_DEFAULTS[key] !== false;
  }
  return pages;
}

router.get('/oversight', requireAdmin, registrarOnly, async (req, res) => {
  try {
    const school = await School.findOne({ _id: req.session.school_id }).lean();
    const stored = (school && school.directorOversight && school.directorOversight.registrar) || {};
    res.json({ pages: oversightPages(stored) });
  } catch (err) {
    console.error('[registrar.js] oversight', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/oversight', requireAdmin, requireRegistrarEdit, async (req, res) => {
  try {
    const pages = oversightPages((req.body && req.body.pages) || {});
    await School.updateOne(
      { _id: req.session.school_id },
      { $set: { 'directorOversight.registrar': pages } }
    );
    await logAudit({ schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id, action: 'oversight_access_update', targetType: 'school', targetId: String(req.session.school_id), details: { workspace: 'registrar' } });
    res.json({ pages });
  } catch (err) {
    console.error('[registrar.js] oversight', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Multer errors arrive before the route handler runs, so they bypass every
// try/catch above and used to reach the client as an opaque 500. Turning them
// into a 413 with the actual ceiling is what tells someone their scan is too big.
router.use((err, req, res, next) => {
  const uploadError = describeUploadError(err, DOC_MB);
  if (!uploadError) return next(err);
  res.status(413).json({ error: uploadError });
});

module.exports = router;