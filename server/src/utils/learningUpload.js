const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');

const LEARN_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'learning');
const THUMB_UPLOAD_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'learning', 'thumbs');
const MAX_FILE_SIZE = 80 * 1024 * 1024;

fs.mkdirSync(LEARN_UPLOAD_DIR, { recursive: true });
fs.mkdirSync(THUMB_UPLOAD_DIR, { recursive: true });

function uniqueName(originalname) {
  const ext = path.extname(originalname || '').toLowerCase();
  const rand = crypto.randomBytes(16).toString('hex');
  return `${Date.now()}_${rand}${ext}`;
}

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    if (file.fieldname === 'thumbnail') cb(null, THUMB_UPLOAD_DIR);
    else cb(null, LEARN_UPLOAD_DIR);
  },
  filename: (req, file, cb) => cb(null, uniqueName(file.originalname))
});

const fileFilter = (req, file, cb) => {
  const ext = path.extname(file.originalname || '').toLowerCase();
  const allowed = ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.pdf', '.doc', '.docx', '.txt', '.ppt', '.pptx', '.xls', '.xlsx', '.zip', '.mp3', '.mp4', '.webm', '.mov', '.wav', '.ogg', '.avi', '.mkv', '.aac', '.epub', '.mobi'];
  if (file.fieldname === 'thumbnail' && !['.jpg', '.jpeg', '.png', '.gif', '.webp'].includes(ext)) {
    return cb(new Error('Thumbnail must be an image'));
  }
  if (!allowed.includes(ext)) {
    return cb(new Error('File type not supported'));
  }
  cb(null, true);
};

const upload = multer({ storage, limits: { fileSize: MAX_FILE_SIZE }, fileFilter });
const uploadFields = upload.fields([{ name: 'file', maxCount: 1 }, { name: 'thumbnail', maxCount: 1 }]);

module.exports = { upload, uploadFields, LEARN_UPLOAD_DIR, THUMB_UPLOAD_DIR };
