// Frame-quality checks for the camera monitor.
//
// A webcam cannot stop someone from putting a hand, tape or a sheet of paper
// over the lens. It can, however, notice that its view has stopped being a real
// scene: black, white, featureless, frozen or disconnected. That observation is
// reported to the invigilator; it never decides a grade.
//
// This module is deliberately free of Electron and DOM APIs so the thresholds
// and the debounce state machine can be tested without a camera.

const DEFAULT_MIN_COVERED_MS = 1500;
const DEFAULT_REPEAT_MS = 60000;

// Luminance stats plus a cheap edge score for one small RGB(A) frame.
// `data` is the RGBA array returned by CanvasRenderingContext2D.getImageData.
function summarizePixels(data, width, height) {
  if (!data || !data.length) return null;
  const w = Math.max(1, Math.floor(Number(width) || 1));
  const h = Math.max(1, Math.floor(Number(height) || 1));
  const count = Math.min(w * h, Math.floor(data.length / 4));
  if (count <= 0) return null;

  // One luminance value per pixel, then mean/std and horizontal/vertical edge
  // energy. A covered lens is dark/flat and has almost no edges; a real room
  // has faces, furniture and lighting gradients.
  const luma = new Float32Array(count);
  let sum = 0;
  let sumSq = 0;
  let dark = 0;
  let bright = 0;
  for (let i = 0; i < count; i++) {
    const p = i * 4;
    const value = 0.2126 * data[p] + 0.7152 * data[p + 1] + 0.0722 * data[p + 2];
    luma[i] = value;
    sum += value;
    sumSq += value * value;
    if (value <= 16) dark += 1;
    if (value >= 240) bright += 1;
  }

  let edge = 0;
  let edgeCount = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (i >= count) break;
      if (x + 1 < w && i + 1 < count) {
        edge += Math.abs(luma[i] - luma[i + 1]);
        edgeCount += 1;
      }
      if (y + 1 < h && i + w < count) {
        edge += Math.abs(luma[i] - luma[i + w]);
        edgeCount += 1;
      }
    }
  }

  const mean = sum / count;
  return {
    mean,
    std: Math.sqrt(Math.max(0, sumSq / count - mean * mean)),
    darkRatio: dark / count,
    brightRatio: bright / count,
    edge: edgeCount ? edge / edgeCount : 0,
    samples: count
  };
}

// Returns '' when the frame looks like a normal scene, or a short reason code
// when it does not. Thresholds favour obvious obstruction over guessing: a dark
// room with visible edges is not treated as covered.
function classifyFrame(stats) {
  if (!stats || !stats.samples) return 'camera-disconnected';
  const { mean, std, darkRatio, brightRatio, edge } = stats;

  // Black tape / lens cap / a hand pressed over the lens.
  if (mean <= 12 && darkRatio >= 0.9 && edge < 4) return 'camera-black';
  // A white sheet or paper held over the lens.
  if (mean >= 245 && brightRatio >= 0.9 && edge < 4) return 'camera-white';
  // Almost no detail at all, whatever the colour: taped-over, blocked or
  // pointed at a featureless surface. Real exam rooms always show some edges.
  if (edge < 1.0 && std < 5) return 'camera-featureless';
  // Dark and flat: a covered lens on a camera with automatic gain.
  if (mean < 55 && std < 9 && edge < 2.5) return 'camera-dark';
  return '';
}

// Reports the onset of an obstruction once, then repeats at a slow interval
// while it persists. Repeated alerts are useful when an invigilator joins late;
// a per-frame alert would be noise.
function createCoverWatch({
  minCoveredMs = DEFAULT_MIN_COVERED_MS,
  repeatMs = DEFAULT_REPEAT_MS
} = {}) {
  let reason = '';
  let since = 0;
  let lastReportedAt = 0;

  return {
    observe(nextReason, now = Date.now()) {
      const clean = typeof nextReason === 'string' ? nextReason : '';
      if (clean !== reason) {
        if (!clean) {
          // Only a clear frame ends the obstruction. A dark or noisy cover can
          // be classified as black on one frame and featureless on the next;
          // treating that as a new event would keep restarting the timer and
          // could delay the report indefinitely.
          reason = '';
          since = 0;
          lastReportedAt = 0;
          return { report: false, reason: '' };
        }
        if (!reason) {
          since = now;
          lastReportedAt = 0;
        }
        reason = clean;
      }
      if (!reason) return { report: false, reason: '' };
      if (now - since < Math.max(0, Number(minCoveredMs) || 0)) {
        return { report: false, reason };
      }
      if (lastReportedAt && now - lastReportedAt < Math.max(0, Number(repeatMs) || 0)) {
        return { report: false, reason };
      }
      lastReportedAt = now;
      return { report: true, reason };
    },
    reset() {
      reason = '';
      since = 0;
      lastReportedAt = 0;
    },
    current() {
      return reason;
    }
  };
}

module.exports = {
  DEFAULT_MIN_COVERED_MS,
  DEFAULT_REPEAT_MS,
  summarizePixels,
  classifyFrame,
  createCoverWatch
};
