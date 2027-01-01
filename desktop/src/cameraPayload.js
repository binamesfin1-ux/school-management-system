// Turn the camera monitor's still frame into an uploadable evidence file.
//
// The renderer only ever sends a JPEG/PNG/WebP data URL, and the main process
// validates the bytes again before uploading. A detection result is not trusted
// to name a file or choose a content type on its own.

const crypto = require('node:crypto');

const MAX_EVIDENCE_BYTES = 2 * 1024 * 1024;

function isJpeg(buffer) {
  return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
}

function isPng(buffer) {
  return buffer.length >= 8
    && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
    && buffer[4] === 0x0d && buffer[5] === 0x0a && buffer[6] === 0x1a && buffer[7] === 0x0a;
}

function isWebp(buffer) {
  return buffer.length >= 12
    && buffer.toString('ascii', 0, 4) === 'RIFF'
    && buffer.toString('ascii', 8, 12) === 'WEBP';
}

const TYPES = {
  'image/jpeg': { extension: 'jpg', matches: isJpeg },
  'image/jpg': { extension: 'jpg', matches: isJpeg },
  'image/png': { extension: 'png', matches: isPng },
  'image/webp': { extension: 'webp', matches: isWebp }
};

function safeFilename(extension, now = Date.now(), random = crypto.randomBytes(6).toString('hex')) {
  return `phone_${now}_${random}.${extension}`;
}

// Returns { buffer, contentType, filename } or null when the payload is not a
// small, genuine image. `maxBytes` is injectable for the unit test.
function decodeEvidenceDataUrl(dataUrl, { maxBytes = MAX_EVIDENCE_BYTES, now = Date.now() } = {}) {
  if (typeof dataUrl !== 'string') return null;
  const match = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
  if (!match) return null;

  const type = TYPES[match[1].toLowerCase()];
  if (!type) return null;

  let buffer;
  try {
    buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
  } catch {
    return null;
  }
  if (!buffer.length || buffer.length > maxBytes) return null;
  if (!type.matches(buffer)) return null;

  return {
    buffer,
    contentType: match[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : match[1].toLowerCase(),
    filename: safeFilename(type.extension, now)
  };
}

module.exports = {
  MAX_EVIDENCE_BYTES,
  isJpeg,
  isPng,
  isWebp,
  safeFilename,
  decodeEvidenceDataUrl
};
