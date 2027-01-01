// ---------------------------------------------------------------------------
// Stale background-generation recovery.
//
// Practice quizzes, study plans and teacher-assigned quizzes all start their AI
// work fire-and-forget after the HTTP response, then persist progress in the DB
// so the client can poll it. If the process restarts or the worker dies before
// the row is finalised, it stays "generating" forever: the client polls it
// indefinitely, and a teacher-assignment's `aiGenerating.generating` flag blocks
// every future retry with "already in progress".
//
// Generation always runs under a bounded model timeout (well under 5 minutes
// here), so anything still generating after this window is dead and is cleared.
// ---------------------------------------------------------------------------

const STALE_GENERATION_MS = 10 * 60 * 1000;

// True when a generation begun at `startedAt` is old enough that it can only be
// a dead job. A missing timestamp is treated as stale (nothing to wait for).
function isStaleGeneration(startedAt, now = Date.now()) {
  const t = startedAt ? new Date(startedAt).getTime() : 0;
  if (!t || Number.isNaN(t)) return true;
  return now - t > STALE_GENERATION_MS;
}

const STALE_MESSAGE = 'Generation was interrupted before it finished. Please try again.';

module.exports = { STALE_GENERATION_MS, isStaleGeneration, STALE_MESSAGE };
