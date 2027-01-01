const { test, describe } = require('node:test');
const assert = require('node:assert/strict');
const {
  summarizePixels,
  classifyFrame,
  createCoverWatch
} = require('../src/cameraQuality');

// Build a tiny RGBA frame from a per-pixel grayscale function so the tests can
// describe a black lens, a white sheet or a real scene without a camera.
function frame(width, height, valueAt) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const value = Math.max(0, Math.min(255, Math.round(valueAt(x, y))));
      const i = (y * width + x) * 4;
      data[i] = value;
      data[i + 1] = value;
      data[i + 2] = value;
      data[i + 3] = 255;
    }
  }
  return data;
}

function statsFor(valueAt, width = 16, height = 12) {
  return summarizePixels(frame(width, height, valueAt), width, height);
}

describe('summarizePixels', () => {
  test('measures a uniform black frame', () => {
    const stats = statsFor(() => 0);
    assert.equal(stats.mean, 0);
    assert.equal(stats.std, 0);
    assert.equal(stats.darkRatio, 1);
    assert.equal(stats.edge, 0);
    assert.equal(stats.samples, 192);
  });

  test('measures a frame with visible edges', () => {
    const stats = statsFor((x) => (x < 8 ? 20 : 220));
    assert.ok(stats.std > 50);
    assert.ok(stats.edge > 5);
  });
});

describe('classifyFrame', () => {
  test('flags a black / taped lens and a white cover', () => {
    assert.equal(classifyFrame(statsFor(() => 0)), 'camera-black');
    assert.equal(classifyFrame(statsFor(() => 255)), 'camera-white');
  });

  test('flags a low-detail grey cover', () => {
    assert.equal(classifyFrame(statsFor(() => 120)), 'camera-featureless');
  });

  test('does not flag a normal frame with detail, even when dim', () => {
    const scene = statsFor((x, y) => 25 + ((x * 13 + y * 7) % 80));
    assert.equal(classifyFrame(scene), '');
  });

  test('reports a missing frame as disconnected', () => {
    assert.equal(classifyFrame(null), 'camera-disconnected');
    assert.equal(classifyFrame({ samples: 0 }), 'camera-disconnected');
  });
});

describe('createCoverWatch', () => {
  test('waits for the minimum duration, then reports the onset once', () => {
    const watch = createCoverWatch({ minCoveredMs: 4000, repeatMs: 60000 });

    assert.equal(watch.observe('camera-black', 1000).report, false);
    assert.equal(watch.observe('camera-black', 3000).report, false);
    assert.equal(watch.observe('camera-black', 5000).report, true);
    assert.equal(watch.observe('camera-black', 8000).report, false);
  });

  test('reports a covered camera quickly with the default timing', () => {
    const watch = createCoverWatch();
    assert.equal(watch.observe('camera-black', 1000).report, false);
    assert.equal(watch.observe('camera-black', 2000).report, false);
    assert.equal(watch.observe('camera-black', 3000).report, true);
  });

  test('repeats slowly while the camera stays covered', () => {
    const watch = createCoverWatch({ minCoveredMs: 0, repeatMs: 60000 });
    assert.equal(watch.observe('camera-black', 1000).report, true);
    assert.equal(watch.observe('camera-black', 30000).report, false);
    assert.equal(watch.observe('camera-black', 62000).report, true);
  });

  test('a clear frame resets the state, so a new cover reports again', () => {
    const watch = createCoverWatch({ minCoveredMs: 0, repeatMs: 60000 });
    assert.equal(watch.observe('camera-black', 1000).report, true);
    assert.equal(watch.observe('', 2000).report, false);
    assert.equal(watch.observe('camera-black', 3000).report, true);
  });

  test('a changing obstruction reason keeps the timer running', () => {
    const watch = createCoverWatch({ minCoveredMs: 4000, repeatMs: 0 });
    assert.equal(watch.observe('camera-disconnected', 1000).report, false);
    assert.equal(watch.observe('camera-black', 3000).report, false);
    assert.equal(watch.observe('camera-dark', 4500).report, false);
    assert.equal(watch.observe('camera-black', 5001).report, true);
  });
});
