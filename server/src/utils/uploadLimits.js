// One place for every upload ceiling.
//
// The caps used to be inline literals scattered across the routes, and they had
// drifted apart: enrollment scans and voice notes both inherited makeUploader's
// 20 MB default while the browser was separately enforcing 4 MB, so the limit a
// user actually hit depended on which layer rejected the file first. Keeping the
// numbers here means the route and the error message below always agree, and the
// client mirrors these same figures.
const MB = 1024 * 1024;

// Photos are the common case (profile pictures, student/guardian portraits,
// chat images) and a phone camera roll rarely needs more than this.
const PHOTO_MB = 5;

// Scans and paperwork: Fayda IDs, report cards, payment receipts.
const DOC_MB = 10;

// Voice notes are already capped at 10 minutes by the chat layer.
const VOICE_MB = 8;

// Chat attachments stay generous because this includes PDFs and images sent in
// conversation, not just pictures.
const CHAT_FILE_MB = 20;

// Learning resources legitimately carry video, so this one stays large.
const LEARNING_MB = 80;

const MB_TO_BYTES = (mb) => mb * MB;

const LABELS = {
  [PHOTO_MB]: `${PHOTO_MB} MB`,
  [DOC_MB]: `${DOC_MB} MB`,
  [VOICE_MB]: `${VOICE_MB} MB`,
  [CHAT_FILE_MB]: `${CHAT_FILE_MB} MB`,
  [LEARNING_MB]: `${LEARNING_MB} MB`
};

// Turns a multer failure into a sentence the UI can show verbatim.
//
// Without this, an oversized upload surfaced as a bare 500 from whichever route
// forgot to check err.code, so people read "server error" instead of being told
// the file was too big.
function describeUploadError(err, maxMb) {
  if (!err) return null;
  if (err.code === 'LIMIT_FILE_SIZE') {
    const cap = LABELS[maxMb] || `${maxMb} MB`;
    return `File too large. Maximum size is ${cap}.`;
  }
  if (err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE') {
    return 'Too many files, or a file field the form does not accept.';
  }
  if (err.code === 'LIMIT_PART_COUNT' || err.code === 'LIMIT_FIELD_COUNT') {
    return 'Too many fields in the upload.';
  }
  if (/file type|not supported|not allowed/i.test(err.message || '')) {
    return err.message;
  }
  return null;
}

module.exports = {
  MB,
  PHOTO_MB,
  DOC_MB,
  VOICE_MB,
  CHAT_FILE_MB,
  LEARNING_MB,
  MB_TO_BYTES,
  describeUploadError
};