// Client mirror of the server's proctoring catalogue (server/src/services/proctor.js).
// The server owns the accepted vocabulary and the stored events; this map only
// turns an event into something readable, so the live monitor and the report page
// never disagree about what a type means or how serious it looks.

export const PROCTOR_LABELS = {
  tab_switch: 'Switched to another tab',
  window_blur: 'Left the exam window',
  new_tab: 'Opened a new tab',
  tab_url_change: 'Visited another page',
  nav_attempt: 'Tried to leave the exam',
  link_click: 'Clicked a link',
  extension_missing: 'Proctoring extension not detected',
  copy: 'Copied',
  cut: 'Cut',
  paste: 'Pasted',
  shortcut: 'Blocked shortcut',
  context_menu: 'Right-click menu',
  idle: 'Went idle',
  fullscreen_exit: 'Left fullscreen',
  camera_phone: 'Phone detected by camera',
  camera_covered: 'Camera view covered or blocked',
  camera_unavailable: 'Camera monitoring unavailable',
  forced_exit: 'Exam app closed during the exam',
  admin_flag: 'Flagged by invigilator'
};

// Severity mirrors the server: 3 = serious, 2 = notable, 1 = minor, 0 = neutral.
export const PROCTOR_SEVERITY = {
  tab_switch: 2,
  window_blur: 2,
  new_tab: 2,
  tab_url_change: 2,
  nav_attempt: 3,
  link_click: 2,
  extension_missing: 3,
  copy: 1,
  cut: 1,
  paste: 1,
  shortcut: 1,
  context_menu: 0,
  idle: 2,
  fullscreen_exit: 1,
  camera_phone: 3,
  camera_covered: 3,
  camera_unavailable: 1,
  forced_exit: 3,
  admin_flag: 3
};

export function labelOf(type) {
  return PROCTOR_LABELS[type] || type;
}

export function severityOf(type) {
  return PROCTOR_SEVERITY[type] ?? 0;
}

// A background/foreground pair for a severity badge, using the shared CSS vars.
export function severityTone(severity) {
  if (severity >= 3) return { background: 'rgba(239,68,68,.22)', color: 'var(--danger)' };
  if (severity === 2) return { background: 'rgba(245,158,11,.22)', color: 'var(--amber)' };
  if (severity === 1) return { background: 'rgba(59,130,246,.2)', color: 'var(--primary)' };
  return { background: 'rgba(148,163,184,.2)', color: 'var(--text-muted)' };
}

export const SOURCE_LABELS = {
  page: 'Page',
  extension: 'Extension',
  admin: 'Invigilator',
  shell: 'Exam app'
};

export function sourceLabel(source) {
  return SOURCE_LABELS[source] || source || 'Page';
}
