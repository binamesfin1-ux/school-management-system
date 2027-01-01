// Receipt image fingerprinting for duplicate detection.
//
// Applicants upload a photo of a payment receipt (TeleBirr, CBE Birr, a bank
// slip...). The reference-number check elsewhere only catches a reused
// reference that was actually readable in the text; this module looks at the
// picture itself so the same receipt card cannot be submitted twice under
// different applicants.
//
// Two fingerprints are produced per receipt:
//   - sha256: the exact bytes — catches the very same file uploaded again.
//   - phash : a 64-bit difference hash (dHash) of the grayscale image, which
//             survives re-encoding, screenshots and light rescaling.
//
// Decoding uses pngjs / jpeg-js (pure JS) so no native image build is needed.
// Formats we cannot decode (PDF, GIF, WEBP) still get the byte hash; only the
// perceptual fingerprint is skipped for them.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// How many of the 64 dHash bits may differ and still be considered the same
// card. Chosen from measurements: an unrelated receipt sits ~24+ bits away,
// while the same picture re-encoded (e.g. a JPEG screenshot) stays under ~10.
// Small enough to avoid flagging genuinely different receipts.
const PHASH_DISTANCE = 10;

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function decodePng(buf) {
  const { PNG } = require('pngjs');
  const png = PNG.sync.read(buf);
  return { width: png.width, height: png.height, data: png.data };
}

function decodeJpeg(buf) {
  const jpeg = require('jpeg-js');
  const img = jpeg.decode(buf, { useTArray: true, maxMemoryUsageInMB: 256 });
  return { width: img.width, height: img.height, data: img.data };
}

function decodeImage(buf, ext) {
  const order = (ext === '.jpg' || ext === '.jpeg')
    ? [decodeJpeg, decodePng]
    : [decodePng, decodeJpeg];
  for (const decode of order) {
    try {
      const img = decode(buf);
      if (img && img.width && img.height && img.data) return img;
    } catch { /* not this format — try the next decoder */ }
  }
  return null;
}

// Average each cell of a gw x gh grid, giving a small grayscale sample that is
// stable against compression and slight scaling.
function grayGrid(img, gw, gh) {
  const { width, height, data } = img;
  const out = new Float64Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) {
    const y0 = Math.floor((gy * height) / gh);
    const y1 = Math.max(y0 + 1, Math.floor(((gy + 1) * height) / gh));
    for (let gx = 0; gx < gw; gx++) {
      const x0 = Math.floor((gx * width) / gw);
      const x1 = Math.max(x0 + 1, Math.floor(((gx + 1) * width) / gw));
      let sum = 0;
      let n = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          const i = (y * width + x) * 4;
          sum += 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          n++;
        }
      }
      out[gy * gw + gx] = n ? sum / n : 0;
    }
  }
  return out;
}

// dHash: one bit per cell, set when the cell is darker than its right neighbour.
function differenceHash(img) {
  const g = grayGrid(img, 9, 8);
  let bits = 0n;
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      bits = (bits << 1n) | (g[y * 9 + x] < g[y * 9 + x + 1] ? 1n : 0n);
    }
  }
  return bits.toString(16).padStart(16, '0');
}

async function fingerprintFile(absPath, originalName) {
  const buf = await fs.promises.readFile(absPath);
  const ext = path.extname(originalName || absPath || '').toLowerCase();
  let phash = '';
  try {
    const img = decodeImage(buf, ext);
    if (img) phash = differenceHash(img);
  } catch { /* unreadable image: the byte hash still applies */ }
  return { sha256: sha256(buf), phash };
}

function hamming(a, b) {
  if (!a || !b || !/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return 64;
  let x = BigInt('0x' + a) ^ BigInt('0x' + b);
  let count = 0;
  while (x) { count += Number(x & 1n); x >>= 1n; }
  return count;
}

module.exports = { fingerprintFile, hamming, PHASH_DISTANCE };
