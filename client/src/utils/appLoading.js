// App-wide loading tracker.
//
// A tiny external store counts foreground work (API requests, lazy route
// chunks, initial auth restore) so the corner indicator can show while the app
// is busy. Silent/background polling opts out via `{ silent: true }` on the
// axios config, so timers never make the indicator flash.

let activeCount = 0;
const listeners = new Set();

function emit() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      /* a subscriber must not break loading tracking */
    }
  }
}

export function getAppLoadingCount() {
  return activeCount;
}

export function subscribeAppLoading(listener) {
  if (typeof listener !== 'function') return () => {};
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function beginAppLoading() {
  activeCount += 1;
  emit();
}

export function endAppLoading() {
  if (activeCount <= 0) return;
  activeCount -= 1;
  emit();
}

// Starts one tracked unit of work and returns an idempotent finish callback.
export function trackAppLoading() {
  beginAppLoading();
  let finished = false;
  return () => {
    if (finished) return;
    finished = true;
    endAppLoading();
  };
}

// Test helper: drops any leaked count without firing subscribers.
export function resetAppLoading() {
  activeCount = 0;
}
