// ---------------------------------------------------------------------------
// In-process registry for exam question generation jobs.
//
// A generation is a single long AI call running in the background, so the only
// way to stop it promptly is to abort the request that produced it. The
// controller lives here, keyed by exam, and the route persists a
// `cancelRequested` flag on the exam as well. The persisted flag is what makes
// stopping (and the disabled Generate button) survive a refresh or a server
// restart: even when this process no longer holds the controller, a worker that
// is still alive will see the flag before it saves anything.
//
// Each job gets a token so an old worker's cleanup can never delete a newer
// job's controller for the same exam.
// ---------------------------------------------------------------------------

const jobs = new Map();

function beginExamGeneration(examId) {
  const key = String(examId);
  const token = Symbol('exam-generation');
  const controller = new AbortController();
  jobs.set(key, { token, controller });
  return { token, signal: controller.signal };
}

// Remove the registry entry only when it still belongs to this job.
function finishExamGeneration(examId, token) {
  const key = String(examId);
  const job = jobs.get(key);
  if (job && (token === undefined || job.token === token)) jobs.delete(key);
}

// Returns true when a live controller was found and aborted.
function abortExamGeneration(examId) {
  const job = jobs.get(String(examId));
  if (!job) return false;
  job.controller.abort();
  return true;
}

function hasExamGeneration(examId) {
  return jobs.has(String(examId));
}

// Axios reports cancellation as ERR_CANCELED/CanceledError; raw fetch reports
// AbortError. Callers use this to tell "the user stopped it" apart from a real
// provider failure.
function isAbortError(err) {
  if (!err) return false;
  return err.name === 'AbortError'
    || err.name === 'CanceledError'
    || err.code === 'ERR_CANCELED'
    || err.code === 'ABORT_ERR';
}

// How long a cancelled job may take to acknowledge before the status endpoint
// closes it anyway. Aborting is normally instantaneous, so this only matters
// when the worker died with the process.
const CANCEL_GRACE_MS = 20 * 1000;

module.exports = {
  beginExamGeneration,
  finishExamGeneration,
  abortExamGeneration,
  hasExamGeneration,
  isAbortError,
  CANCEL_GRACE_MS
};
