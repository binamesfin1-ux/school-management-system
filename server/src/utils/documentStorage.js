const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Uploaded application documents (previous-year report cards) live in their own
// directory. Unlike /uploads/registrations this folder is never served by the
// generic static handler: every read goes through an endpoint that checks the
// caller owns the application or is authorised admissions staff for its school.
const APPLICATIONS_DIR = path.resolve(__dirname, '..', '..', 'uploads', 'applications');

function ensureDir() {
  fs.mkdirSync(APPLICATIONS_DIR, { recursive: true });
}

const ALLOWED = {
  '.pdf': 'application/pdf',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png'
};

// Multer's fileFilter already rejects other extensions, but an extension is a
// claim by the browser. These are the leading bytes the format itself must
// carry before the file is allowed anywhere near the database.
function matchesSignature(ext, head) {
  if (ext === '.pdf') {
    return head.length >= 5 && head.slice(0, 5).toString('latin1') === '%PDF-';
  }
  if (ext === '.jpg' || ext === '.jpeg') {
    return head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
  }
  if (ext === '.png') {
    return head.length >= 8
      && head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47
      && head[4] === 0x0d && head[5] === 0x0a && head[6] === 0x1a && head[7] === 0x0a;
  }
  return false;
}

function readHead(filePath, bytes = 16) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.alloc(bytes);
    const read = fs.readSync(fd, buffer, 0, bytes, 0);
    return buffer.slice(0, read);
  } finally {
    fs.closeSync(fd);
  }
}

// Validates a report-card upload and moves it into private application storage.
// Returns { ok, document } or { ok: false, error }.
async function storeApplicationDocument(file) {
  if (!file || !file.path) return { ok: false, error: 'No file was uploaded.' };
  const original = path.basename(String(file.originalname || ''));
  const ext = path.extname(original).toLowerCase();
  const expectedMime = ALLOWED[ext];
  if (!expectedMime) {
    removeFile(file.path);
    return { ok: false, error: 'Upload a PDF, JPG/JPEG or PNG report card.' };
  }
  if (Number(file.size) > 10 * 1024 * 1024) {
    removeFile(file.path);
    return { ok: false, error: 'The report card must be 10 MB or smaller.' };
  }

  let head;
  try {
    head = readHead(file.path);
  } catch {
    removeFile(file.path);
    return { ok: false, error: 'The uploaded file could not be read. Please try again.' };
  }
  if (!matchesSignature(ext, head)) {
    removeFile(file.path);
    return { ok: false, error: 'That file does not look like a real PDF, JPG or PNG. Upload the original report card image or PDF.' };
  }

  ensureDir();
  const storedName = `${Date.now()}_${crypto.randomBytes(16).toString('hex')}${ext}`;
  const destination = path.join(APPLICATIONS_DIR, storedName);
  try {
    fs.renameSync(file.path, destination);
  } catch {
    // Cross-device or a file still being flushed: fall back to copy + unlink.
    try {
      fs.copyFileSync(file.path, destination);
      removeFile(file.path);
    } catch {
      removeFile(file.path);
      return { ok: false, error: 'The report card could not be stored. Please try again.' };
    }
  }

  return {
    ok: true,
    document: {
      originalFilename: original.slice(0, 180),
      storagePath: `applications/${storedName}`,
      fileType: expectedMime,
      fileSize: Number(file.size) || fs.statSync(destination).size
    }
  };
}

// Resolve a stored `applications/<name>` path to an absolute file, refusing any
// value that could escape the private directory.
function resolveStoredDocument(storagePath) {
  const value = String(storagePath || '');
  if (!value.startsWith('applications/')) return null;
  const name = path.basename(value.slice('applications/'.length));
  if (!name || name !== value.slice('applications/'.length)) return null;
  const absolute = path.join(APPLICATIONS_DIR, name);
  if (!absolute.startsWith(APPLICATIONS_DIR + path.sep)) return null;
  return fs.existsSync(absolute) ? absolute : null;
}

function removeStoredDocument(storagePath) {
  const absolute = resolveStoredDocument(storagePath);
  if (absolute) removeFile(absolute);
}

function removeFile(filePath) {
  if (!filePath) return;
  try { fs.unlinkSync(filePath); } catch { /* already gone */ }
}

module.exports = {
  APPLICATIONS_DIR,
  ALLOWED_TYPES: Object.keys(ALLOWED),
  storeApplicationDocument,
  resolveStoredDocument,
  removeStoredDocument,
  removeFile
};
