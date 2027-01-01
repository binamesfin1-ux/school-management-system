import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react';
import api from '../../api';

// The platform's health, alerts and dashboard payload live in one module-level
// store so the top-bar indicator and the Owner Console always render the same
// instant of data. Without this the pill on every page would run its own probe
// and could disagree with the dashboard underneath it.
//
// A single in-flight request is shared by every subscriber: landing on the
// console while the top bar is already fetching yields one GET, not two.

let state = { data: null, loading: false, error: '', fetchedAt: 0 };
const listeners = new Set();
let inflight = null;

function emit(patch) {
  state = { ...state, ...patch };
  for (const fn of listeners) fn();
}

function subscribe(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

function snapshot() {
  return state;
}

// Never starts a second request while one is running; a caller that wants a
// fresh reading simply shares the one already in the air.
export function loadPlatformStatus() {
  if (inflight) return inflight;
  emit({ loading: true, error: '' });
  inflight = api
    .get('/superadmin/dashboard')
    .then((res) => {
      emit({ data: res.data, loading: false, fetchedAt: Date.now() });
      return res.data;
    })
    .catch((err) => {
      emit({
        loading: false,
        error: err.response?.status === 401
          ? 'Your session has expired. Sign out and sign in again.'
          : err.response?.data?.error || 'Could not reach the platform services.'
      });
      throw err;
    })
    .finally(() => { inflight = null; });
  return inflight;
}

/**
 * Subscribe to the shared platform status.
 *
 * `revalidate` refetches on mount (the console wants current data every time it
 * opens); without it a consumer only triggers the very first load, so moving
 * between owner pages never re-downloads the dashboard. Because the load is
 * de-duplicated module-side, the top bar and the dashboard mounting together
 * still issue a single request.
 */
export function usePlatformStatus({ revalidate = false } = {}) {
  const snap = useSyncExternalStore(subscribe, snapshot);
  const booted = useRef(false);

  useEffect(() => {
    if (revalidate) {
      loadPlatformStatus().catch(() => { /* error is in the snapshot */ });
      return;
    }
    // Bootstrap once per session: only if nothing has been fetched, and only
    // from the first consumer to ask.
    if (booted.current) return;
    booted.current = true;
    if (!state.fetchedAt && !state.loading && !state.error) {
      loadPlatformStatus().catch(() => { /* error is in the snapshot */ });
    }
  }, [revalidate]);

  const reload = useCallback(() => loadPlatformStatus().catch(() => { /* error is in the snapshot */ }), []);

  return {
    data: snap.data,
    loading: snap.loading,
    error: snap.error,
    fetchedAt: snap.fetchedAt,
    reload
  };
}

// Human words for the pill. The status is always written out next to its dot so
// the indicator never relies on colour alone.
export const OVERALL_LABEL = {
  operational: 'Operational',
  degraded: 'Degraded',
  unavailable: 'Outage',
  not_configured: 'Not configured',
  unknown: 'Checking…'
};
