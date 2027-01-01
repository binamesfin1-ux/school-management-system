const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const { mapCropBBox, computeEvidenceCrop } = require('../src/cameraEvidence');

describe('mapCropBBox', () => {
  test('maps a detection from a zoomed crop back to full-frame coordinates', () => {
    const crop = { x: 256, y: 192, width: 384, height: 288 };
    const mapped = mapCropBBox([80, 60, 160, 120], crop, 320, 240);
    assert.deepEqual(mapped, [352, 264, 192, 144]);
  });

  test('returns an empty bbox when the detection has none', () => {
    assert.deepEqual(mapCropBBox([], { x: 0, y: 0, width: 10, height: 10 }, 100, 100), []);
    assert.deepEqual(mapCropBBox(null, { x: 0, y: 0, width: 10, height: 10 }, 100, 100), []);
  });
});

describe('computeEvidenceCrop', () => {
  test('frames a small phone with padding and the output aspect', () => {
    const crop = computeEvidenceCrop([300, 200, 40, 80], 640, 480, 4 / 3);
    assert.ok(crop.width < 640, 'zooms in on a small phone');
    assert.ok(crop.height < 480);
    assert.ok(Math.abs(crop.width / crop.height - 4 / 3) < 0.001);
    assert.ok(crop.x <= 300 && crop.x + crop.width >= 340);
    assert.ok(crop.y <= 200 && crop.y + crop.height >= 280);
  });

  test('keeps the crop inside the frame near an edge', () => {
    const crop = computeEvidenceCrop([600, 420, 30, 50], 640, 480, 4 / 3);
    assert.ok(crop.x >= 0 && crop.y >= 0);
    assert.ok(crop.x + crop.width <= 640 + 1e-6);
    assert.ok(crop.y + crop.height <= 480 + 1e-6);
  });

  test('falls back to the whole frame without a usable bbox', () => {
    assert.deepEqual(computeEvidenceCrop(null, 640, 480), { x: 0, y: 0, width: 640, height: 480 });
    assert.deepEqual(computeEvidenceCrop([1, 2, 0, 4], 640, 480), { x: 0, y: 0, width: 640, height: 480 });
  });

  test('a large phone box uses the whole frame rather than cropping it out', () => {
    const crop = computeEvidenceCrop([250, 110, 130, 280], 640, 480);
    assert.equal(crop.width, 640);
    assert.equal(crop.height, 480);
  });
});
