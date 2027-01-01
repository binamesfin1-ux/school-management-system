// Phone-in-frame detection state for the camera monitor.
//
// The detector itself is COCO-SSD (a local model; see camera-preload.js). This
// module owns the part that must be predictable and testable: a moderate
// detection needs a second hit within a short window, a very high-confidence
// hit fires immediately, and the same phone must not create a burst of
// snapshots.
//
// It never decides a grade. A confirmed detection becomes one proctoring
// observation with a still image for the invigilator.

const PHONE_CLASS = 'cell phone';
const DEFAULT_MIN_SCORE = 0.3;
const DEFAULT_CONFIRMATIONS = 2;
const DEFAULT_COOLDOWN_MS = 12000;
const DEFAULT_WINDOW_MS = 2500;
const DEFAULT_FAST_SCORE = 0.85;

// Best `cell phone` detection at or above the score floor, or null.
function findPhone(detections, minScore = DEFAULT_MIN_SCORE) {
  if (!Array.isArray(detections)) return null;
  let best = null;
  for (const detection of detections) {
    if (!detection || detection.class !== PHONE_CLASS) continue;
    const score = Number(detection.score);
    if (!Number.isFinite(score) || score < minScore) continue;
    if (!best || score > best.score) {
      best = {
        score,
        // Bounding box is useful for a future crop/preview; keep it primitive so
        // this module stays Electron-free and easy to test.
        bbox: Array.isArray(detection.bbox) ? detection.bbox.slice(0, 4) : []
      };
    }
  }
  return best;
}

// A tiny state machine: `observe()` is called once per detector frame.
// - a very clear detection (`score >= fastScore`) fires on the first frame
// - otherwise `confirmations` hits inside `windowMs` trigger, even when an
//   intervening detector frame missed (a phone held at an angle can flicker in
//   and out of the model from frame to frame)
// - hits older than the window expire so a stale match cannot combine with a
//   fresh one
// - `cooldownMs` suppresses another trigger for the same phone
function createPhoneWatch({
  minScore = DEFAULT_MIN_SCORE,
  confirmations = DEFAULT_CONFIRMATIONS,
  cooldownMs = DEFAULT_COOLDOWN_MS,
  windowMs = DEFAULT_WINDOW_MS,
  fastScore = DEFAULT_FAST_SCORE
} = {}) {
  const need = Math.max(1, Math.floor(Number(confirmations) || DEFAULT_CONFIRMATIONS));
  const cooldown = Math.max(0, Number(cooldownMs) || 0);
  const horizon = Math.max(0, Number(windowMs) || 0);
  const fast = Number.isFinite(Number(fastScore)) ? Number(fastScore) : DEFAULT_FAST_SCORE;
  let hits = [];
  let lastTriggerAt = null;

  function prune(now) {
    const cutoff = now - horizon;
    hits = hits.filter((at) => at >= cutoff);
  }

  function coolingDown(now) {
    return lastTriggerAt !== null && now - lastTriggerAt < cooldown;
  }

  function fire(now, hit) {
    lastTriggerAt = now;
    // Start a fresh window after a report, so the next snapshot needs the same
    // confirmation rather than firing on every following frame.
    hits = [];
    return { trigger: true, score: hit.score, bbox: hit.bbox, streak: 0 };
  }

  return {
    observe(detections, now = Date.now()) {
      prune(now);
      const hit = findPhone(detections, minScore);
      if (!hit) {
        return { trigger: false, score: 0, bbox: [], streak: hits.length };
      }
      if (hit.score >= fast) {
        if (coolingDown(now)) {
          return { trigger: false, score: hit.score, bbox: hit.bbox, streak: hits.length, cooldown: true };
        }
        return fire(now, hit);
      }
      hits.push(now);
      if (hits.length < need) {
        return { trigger: false, score: hit.score, bbox: hit.bbox, streak: hits.length };
      }
      if (coolingDown(now)) {
        return { trigger: false, score: hit.score, bbox: hit.bbox, streak: hits.length, cooldown: true };
      }
      return fire(now, hit);
    },
    reset() {
      hits = [];
      lastTriggerAt = null;
    }
  };
}

module.exports = {
  PHONE_CLASS,
  DEFAULT_MIN_SCORE,
  DEFAULT_CONFIRMATIONS,
  DEFAULT_COOLDOWN_MS,
  DEFAULT_WINDOW_MS,
  DEFAULT_FAST_SCORE,
  findPhone,
  createPhoneWatch
};
