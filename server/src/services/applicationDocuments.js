const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ApplicationDocument } = require('../models');
const {
  storeApplicationDocument,
  removeStoredDocument,
  APPLICATIONS_DIR,
  removeFile
} = require('../utils/documentStorage');

const CATEGORY = 'previous_report_card';
const UPLOAD_ROOT = path.resolve(__dirname, '..', '..', 'uploads');

function serializeDocument(doc) {
  if (!doc) return null;
  return {
    id: String(doc._id),
    category: doc.category,
    originalFilename: doc.originalFilename,
    fileType: doc.fileType,
    fileSize: doc.fileSize,
    academicYear: doc.academicYear || '',
    reviewStatus: doc.reviewStatus,
    reviewNotes: doc.reviewNotes || '',
    reviewedBy: doc.reviewedBy || '',
    reviewedAt: doc.reviewedAt || null,
    uploadedAt: doc.uploadedAt,
    uploadedBy: doc.uploadedBy || ''
  };
}

// Moves a legacy /uploads/registrations/... file (from a draft created before
// ApplicationDocument existed) into private application storage and records it.
async function adoptLegacyPath(reg) {
  const legacy = String((reg.studentInfo && reg.studentInfo.previousReportCardPath) || '');
  if (!legacy) return null;
  const relative = legacy.replace(/^\/?uploads\//, '');
  const source = path.join(UPLOAD_ROOT, relative);
  if (!source.startsWith(UPLOAD_ROOT + path.sep) || !fs.existsSync(source)) return null;

  fs.mkdirSync(APPLICATIONS_DIR, { recursive: true });
  const ext = path.extname(source).toLowerCase();
  const name = `${Date.now()}_${crypto.randomBytes(16).toString('hex')}${ext}`;
  const destination = path.join(APPLICATIONS_DIR, name);
  try {
    fs.renameSync(source, destination);
  } catch {
    try {
      fs.copyFileSync(source, destination);
      removeFile(source);
    } catch {
      return null;
    }
  }
  const size = fs.statSync(destination).size;
  const type = ext === '.pdf' ? 'application/pdf' : ext === '.png' ? 'image/png' : 'image/jpeg';
  return ApplicationDocument.create({
    schoolId: reg.schoolId,
    registrationId: reg._id,
    category: CATEGORY,
    originalFilename: path.basename(relative).slice(0, 180),
    storagePath: `applications/${name}`,
    fileType: type,
    fileSize: size,
    academicYear: reg.academicYear || '',
    uploadedBy: 'applicant'
  });
}

// Validates, stores and links a report card. Replacing a document supersedes the
// previous row rather than deleting it, so the admissions trail is preserved.
async function attachReportCard(reg, file, { uploadedBy = 'applicant' } = {}) {
  const stored = await storeApplicationDocument(file);
  if (!stored.ok) return { error: stored.error, status: 400 };

  const previous = reg.reportCardDocument
    ? await ApplicationDocument.findById(reg.reportCardDocument)
    : null;

  const doc = await ApplicationDocument.create({
    schoolId: reg.schoolId,
    registrationId: reg._id,
    category: CATEGORY,
    originalFilename: stored.document.originalFilename,
    storagePath: stored.document.storagePath,
    fileType: stored.document.fileType,
    fileSize: stored.document.fileSize,
    academicYear: reg.academicYear || '',
    uploadedBy,
    reviewStatus: 'pending',
    uploadedAt: new Date()
  });

  if (previous && String(previous.registrationId) === String(reg._id)) {
    previous.reviewStatus = 'superseded';
    previous.reviewNotes = previous.reviewNotes || 'Replaced by a newer upload.';
    await previous.save();
  }

  reg.reportCardDocument = doc._id;
  if (!reg.studentInfo) reg.studentInfo = {};
  reg.studentInfo.previousReportCardPath = `/uploads/${stored.document.storagePath}`;
  reg.reviewedBy = '';
  reg.reviewedAt = null;
  await reg.save();
  return { document: doc };
}

// Guarantees a submitted application has a document row for its upload. A draft
// from before this feature (path only) is adopted once, so it can still be
// submitted without asking the applicant to find the same file again.
async function ensureReportCardDocument(reg) {
  if (reg.reportCardDocument) {
    const doc = await ApplicationDocument.findOne({
      _id: reg.reportCardDocument,
      registrationId: reg._id,
      category: CATEGORY
    });
    if (doc) return doc;
  }
  const adopted = await adoptLegacyPath(reg);
  if (adopted) {
    reg.reportCardDocument = adopted._id;
    await reg.save();
    return adopted;
  }
  return null;
}

async function linkDocumentToStudent(reg, student) {
  const doc = reg.reportCardDocument
    ? await ApplicationDocument.findById(reg.reportCardDocument)
    : null;
  if (!doc) return null;
  doc.studentId = student.studentId;
  await doc.save();
  student.previousReportCardDocument = doc._id;
  student.previousReportCardPath = `/uploads/${doc.storagePath}`;
  student.registrationId = reg._id;
  await student.save();
  return doc;
}

async function removeDocument(doc) {
  if (!doc) return;
  removeStoredDocument(doc.storagePath);
  await ApplicationDocument.deleteOne({ _id: doc._id });
}

module.exports = {
  CATEGORY,
  serializeDocument,
  attachReportCard,
  ensureReportCardDocument,
  linkDocumentToStudent,
  removeDocument
};
