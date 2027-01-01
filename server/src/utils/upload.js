const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');

// Generic disk upload helper shared by registrations, absence requests, family
// voice messages and polls. Each caller gets its own sub-directory under
// server/uploads with an extension whitelist.
function makeUploader(subdir, allowedExts, maxMb = 20) {
  const UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', subdir);
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const allowed = allowedExts || ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx', '.mp3', '.aac', '.wav', '.ogg', '.webm'];

  function uniqueName(originalname) {
    const ext = path.extname(originalname || '').toLowerCase();
    const rand = crypto.randomBytes(16).toString('hex');
    return `${Date.now()}_${rand}${ext}`;
  }

  const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_DIR),
    filename: (req, file, cb) => cb(null, uniqueName(file.originalname))
  });

  const fileFilter = (req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (!allowed.includes(ext)) {
      return cb(new Error(`File type not supported (${ext}). Allowed: ${allowed.join(', ')}`));
    }
    cb(null, true);
  };

  const upload = multer({ storage, limits: { fileSize: maxMb * 1024 * 1024 }, fileFilter });
  return { upload, UPLOAD_DIR, urlPrefix: `/uploads/${subdir}/` };
}

module.exports = { makeUploader };