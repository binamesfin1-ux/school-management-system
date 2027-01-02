// Pure helpers for the APK/browser pull-to-refresh gesture. Kept framework-free
// so the route rules and gesture math can be unit tested.

export const EXAM_SESSION_PATH = '/student/exam-session';
export const PULL_THRESHOLD = 72;
export const PULL_MAX = 110;

function normalizePath(pathname) {
  const value = typeof pathname === 'string' ? pathname : '';
  if (!value.startsWith('/')) return '/';
  if (value.length <= 1) return '/';
  return value.replace(/\/+$/, '') || '/';
}

// Refreshing is allowed on every page except an open exam sheet. The exam
// session owns unsaved answers, timers, proctoring and the native exam lock.
export function isPullToRefreshAllowed(pathname) {
  const path = normalizePath(pathname);
  return path !== EXAM_SESSION_PATH && !path.startsWith(`${EXAM_SESSION_PATH}/`);
}

// Rubber-band resistance: the further the finger travels the less the sheet
// follows, capped so the gesture never tears the page apart.
export function pullDistance(deltaY) {
  const dy = Number(deltaY) || 0;
  if (dy <= 0) return 0;
  return Math.min(PULL_MAX, dy * 0.5);
}

export function isEditableTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return !!target.closest(
    'input, textarea, select, [contenteditable="true"], [role="textbox"], .ui-modal, .modal-overlay, [role="dialog"], .tray, .studio-panel, .studio-history, .bnexus-sidebar'
  );
}
