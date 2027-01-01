// Magic-byte checks for image uploads.
//
// A filename extension is a claim, not proof. The camera evidence route uses
// these before it stores a still frame, so a renamed executable can never land
// in the evidence folder.

function isJpeg(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 3 &&
    buffer[0] === 0xff &&
    buffer[1] === 0xd8 &&
    buffer[2] === 0xff
  );
}

function isPng(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  );
}

function isWebp(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  );
}

const BY_EXTENSION = {
  '.jpg': isJpeg,
  '.jpeg': isJpeg,
  '.png': isPng,
  '.webp': isWebp
};

// True when the bytes match the declared image extension. An unknown extension
// is false, so callers must whitelist before they call this.
function imageBytesMatchExt(buffer, extension) {
  const check = BY_EXTENSION[String(extension || '').toLowerCase()];
  return typeof check === 'function' ? check(buffer) : false;
}

module.exports = {
  isJpeg,
  isPng,
  isWebp,
  imageBytesMatchExt
};
