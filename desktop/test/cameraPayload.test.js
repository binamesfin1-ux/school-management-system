const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  MAX_EVIDENCE_BYTES,
  decodeEvidenceDataUrl
} = require('../src/cameraPayload');

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0xff, 0xd9]);
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

function dataUrl(type, buffer) {
  return `data:${type};base64,${buffer.toString('base64')}`;
}

describe('decodeEvidenceDataUrl', () => {
  test('accepts a real JPEG and gives it a safe generated name', () => {
    const decoded = decodeEvidenceDataUrl(dataUrl('image/jpeg', JPEG), { now: 1234 });
    assert.ok(decoded);
    assert.equal(decoded.contentType, 'image/jpeg');
    assert.equal(decoded.buffer.equals(JPEG), true);
    assert.match(decoded.filename, /^phone_1234_[a-f0-9]{12}\.jpg$/);
  });

  test('accepts PNG and WebP magic bytes', () => {
    const png = decodeEvidenceDataUrl(dataUrl('image/png', PNG));
    assert.equal(png.contentType, 'image/png');
    assert.equal(png.filename.endsWith('.png'), true);

    const webp = Buffer.concat([
      Buffer.from('RIFF'),
      Buffer.from([0x00, 0x00, 0x00, 0x00]),
      Buffer.from('WEBP')
    ]);
    assert.equal(decodeEvidenceDataUrl(dataUrl('image/webp', webp)).contentType, 'image/webp');
  });

  test('rejects a declared image whose bytes are something else', () => {
    // A renamed executable / HTML payload must never be stored as evidence.
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    assert.equal(decodeEvidenceDataUrl(dataUrl('image/jpeg', html)), null);
  });

  test('rejects non-image schemes, bad base64 and oversized payloads', () => {
    assert.equal(decodeEvidenceDataUrl('data:text/html;base64,PGgxPg=='), null);
    assert.equal(decodeEvidenceDataUrl('https://example.com/a.jpg'), null);
    assert.equal(decodeEvidenceDataUrl('data:image/jpeg;base64,!!!!'), null);

    const huge = Buffer.concat([JPEG, Buffer.alloc(MAX_EVIDENCE_BYTES)]);
    assert.equal(decodeEvidenceDataUrl(dataUrl('image/jpeg', huge)), null);
  });

  test('honours an injected size ceiling', () => {
    assert.equal(decodeEvidenceDataUrl(dataUrl('image/jpeg', JPEG), { maxBytes: 3 }), null);
  });
});
