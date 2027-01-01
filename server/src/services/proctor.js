// Proctoring event catalogue and payload hygiene.
//
// Proctoring here is REPORT-ONLY. Nothing in this module (or the routes that use
// it) ever grades, submits or fails an exam; observations are recorded for staff
// review. The single source of truth for which event names are accepted lives
// here so the page, the browser extension and the invigilator flag all write the
// same vocabulary -- the old client sent `copy`/`paste` while the server only
// accepted `copy_paste`, so clipboard violations were silently dropped.

const PROCTOR_EVENT_TYPES = {
  // Focus / navigation -- the serious signals.
  tab_switch:        { severity: 2, label: 'Switched to another tab' },
  window_blur:       { severity: 2, label: 'Left the exam window' },
  new_tab:           { severity: 2, label: 'Opened a new tab' },
  tab_url_change:    { severity: 2, label: 'Visited another page' },
  nav_attempt:       { severity: 3, label: 'Tried to leave the exam' },
  link_click:        { severity: 2, label: 'Clicked a link' },
  extension_missing: { severity: 3, label: 'Proctoring extension not detected' },
  // Clipboard / input.
  copy:              { severity: 1, label: 'Copied' },
  cut:               { severity: 1, label: 'Cut' },
  paste:             { severity: 1, label: 'Pasted' },
  shortcut:          { severity: 1, label: 'Blocked shortcut' },
  context_menu:      { severity: 0, label: 'Opened the right-click menu' },
  // Behaviour / display.
  idle:              { severity: 2, label: 'Went idle' },
  fullscreen_exit:   { severity: 1, label: 'Left fullscreen' },
  // Camera monitor in the native exam shell. A confirmed phone in frame is
  // attached as a still image on the sitting; it is report-only and never
  // grades/submits the paper. `camera_unavailable` records a coverage gap (no
  // camera, permission refused, model failed) so a clean-looking sitting is
  // never mistaken for one that was camera-covered.
  camera_phone:      { severity: 3, label: 'Phone detected by camera' },
  camera_covered:    { severity: 3, label: 'Camera view covered or blocked' },
  camera_unavailable:{ severity: 1, label: 'Camera monitoring unavailable' },
  // Native exam shell: the app was closed/killed while a paper was open.
  // Reported on the next launch; never grades/submits the paper.
  forced_exit:       { severity: 3, label: 'Exam app closed during the exam' },
  // Invigilator action.
  admin_flag:        { severity: 3, label: 'Flagged by invigilator' }
};

function isProctorEventType(type) {
  return Object.prototype.hasOwnProperty.call(PROCTOR_EVENT_TYPES, type);
}

// Names the page (and older builds) used before the catalogue was unified. They
// are accepted on input and folded onto the canonical name, so an in-flight
// deployment never silently drops a real signal -- the very failure mode this
// module exists to prevent (`copy`/`paste` were dropped when the server only
// knew `copy_paste`).
const PROCTOR_EVENT_ALIASES = {
  blur: 'window_blur',
  app_switch: 'window_blur',
  copy_paste: 'paste'
};

// The canonical name for an input type, or '' when nothing recognises it.
function canonicalEventType(type) {
  if (isProctorEventType(type)) return type;
  if (Object.prototype.hasOwnProperty.call(PROCTOR_EVENT_ALIASES, type)) {
    return PROCTOR_EVENT_ALIASES[type];
  }
  return '';
}

function severityOf(type) {
  const entry = PROCTOR_EVENT_TYPES[type];
  return entry ? entry.severity : 0;
}

function labelOf(type) {
  const entry = PROCTOR_EVENT_TYPES[type];
  return entry ? entry.label : type;
}

// Keep only origin + path. A proctoring log must never become a leak vector, and
// tokens, session ids and personal identifiers routinely live in the query
// string (e.g. ?token=..., ?student=...). Anything that is not a plain http(s)
// URL is dropped rather than stored.
function sanitizeUrl(raw) {
  if (typeof raw !== 'string' || !raw) return '';
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return (u.origin + u.pathname).slice(0, 500);
  } catch {
    return '';
  }
}

const MAX_DURATION_MS = 6 * 60 * 60 * 1000; // 6h ceiling on a "focus lost" span
// Anything more than a minute in the future is a clock problem, not a real
// timestamp; clamp to now so a spoofed `at` cannot push an event out of range.
const FUTURE_SLACK_MS = 60 * 1000;

// Coerce one client-supplied event into the stored shape, dropping anything
// unknown. Returns null when the event cannot be trusted (no recognised type).
function normalizeProctorEvent(raw, { source = 'page', total = 0, by = '' } = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const type = typeof raw.type === 'string' ? canonicalEventType(raw.type) : '';
  if (!type) return null;

  let at = raw.at ? new Date(raw.at) : new Date();
  if (Number.isNaN(at.getTime()) || at.getTime() > Date.now() + FUTURE_SLACK_MS) {
    at = new Date();
  }

  const dur = Number(raw.durationMs);
  const durationMs = Number.isFinite(dur) && dur > 0 ? Math.min(Math.floor(dur), MAX_DURATION_MS) : 0;

  return {
    type,
    source: source === 'extension' ? 'extension' : source === 'admin' ? 'admin' : source === 'shell' ? 'shell' : 'page',
    at,
    reportId: typeof raw.reportId === 'string' ? raw.reportId.trim().slice(0, 80) : '',
    durationMs,
    url: sanitizeUrl(raw.url),
    title: typeof raw.title === 'string' ? raw.title.slice(0, 200) : '',
    keyCombo: typeof raw.keyCombo === 'string' ? raw.keyCombo.slice(0, 40) : '',
    detail: typeof raw.detail === 'string' ? raw.detail.slice(0, 500) : '',
    total: total || 0,
    by: by || ''
  };
}

// Shape a stored event for the report APIs, adding the derived label/severity so
// consumers do not need their own copy of the catalogue.
function serializeProctorEvent(ev) {
  const type = ev.type || '';
  return {
    type,
    label: labelOf(type),
    severity: severityOf(type),
    source: ev.source || 'page',
    at: ev.at,
    reportId: ev.reportId || '',
    durationMs: ev.durationMs || 0,
    url: ev.url || '',
    title: ev.title || '',
    keyCombo: ev.keyCombo || '',
    detail: ev.detail || ev.note || '',
    total: ev.total || 0,
    by: ev.by || '',
    // Camera evidence filename. The caller turns this into an authenticated
    // `/api/exams/proctor/evidence/...` URL; raw uploads stay private.
    evidenceFile: ev.evidenceFile || ''
  };
}

module.exports = {
  PROCTOR_EVENT_TYPES,
  PROCTOR_EVENT_ALIASES,
  isProctorEventType,
  canonicalEventType,
  severityOf,
  labelOf,
  sanitizeUrl,
  normalizeProctorEvent,
  serializeProctorEvent
};
