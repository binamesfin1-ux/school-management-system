// Bridge to the native desktop/Android shell.
//
// The desktop shell (desktop/src/preload.js) and the future Android shell expose
// the same `window.examShell` object, so the web app never needs to know which
// platform it is running on. In a normal browser the object is absent and the
// native helpers are no-ops; the active-exam route lock still works.

const bridge = typeof window !== 'undefined' ? window.examShell : null;

function cleanShellName(value) {
  if (typeof value !== 'string') return '';
  const name = value.trim().replace(/\s+/g, ' ');
  return name ? name.slice(0, 80) : '';
}

export const isExamShell = !!(bridge && bridge.isShell === true);
export const examShellPlatform = bridge?.platform || '';
export const examShellVersion = bridge?.version || '';
// The native program/APK supplies its own display name through the bridge.
// Older shell builds and normal browsers fall back to the product name.
export const examShellName = isExamShell
  ? cleanShellName(bridge?.appName) || cleanShellName(bridge?.shellName) || 'EduOS One'
  : 'EduOS One';
export const canOpenExamShellConfig = typeof bridge?.openConfig === 'function';
export const canCheckExamShellCamera = typeof bridge?.checkCamera === 'function';

// Opens the desktop shell's password-protected configuration window. Browser
// deployments and older shell builds do not expose the bridge method.
export function openExamShellConfig() {
  if (typeof bridge?.openConfig !== 'function') return false;
  try {
    bridge.openConfig();
    return true;
  } catch {
    return false;
  }
}

// Asks the desktop shell to verify that a camera is present and usable before
// a proctored paper opens. Browsers and older shells are treated as
// not-required so they keep their existing behaviour.
export async function checkExamShellCamera(meta) {
  if (typeof bridge?.checkCamera !== 'function') {
    return { ok: true, required: false, skipped: 'unsupported' };
  }
  try {
    const result = await bridge.checkCamera({
      proctorEnabled: meta?.proctorEnabled !== false
    });
    if (!result || typeof result !== 'object') {
      return { ok: false, required: true, reason: 'camera-unavailable' };
    }
    return {
      ok: result.ok === true,
      required: result.required !== false,
      reason: typeof result.reason === 'string' ? result.reason : '',
      label: typeof result.label === 'string' ? result.label : ''
    };
  } catch {
    return { ok: false, required: true, reason: 'camera-unavailable' };
  }
}

// While a paper is open the whole app is locked to that paper until it is
// submitted. Outside a sitting every page of the website is available normally,
// in the shell and in a browser alike.
const ACTIVE_EXAM_PREFIX = '/student/exam-session';

let activeExam = null;
const activeExamListeners = new Set();

function examPathFor(meta) {
  const raw = typeof meta?.examId === 'string' ? meta.examId.trim() : '';
  const safeId = /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : '';
  return safeId ? `${ACTIVE_EXAM_PREFIX}/${encodeURIComponent(safeId)}` : ACTIVE_EXAM_PREFIX;
}

function notifyActiveExam() {
  for (const listener of activeExamListeners) {
    try {
      listener(activeExam ? { ...activeExam } : null);
    } catch {
      /* a subscriber must not break the page */
    }
  }
}

// Lifecycle kinds the browser page cannot observe because the native window
// consumed them first. The page-owned signals (`blur`, `minimize`, `hide`,
// `screen-lock`, `suspend`) are deliberately absent: the page already reports
// its own visibilitychange/window-blur, and adding the native copy would double
// every switch on the invigilator's board. `resume`/`focus` are not violations.
const NATIVE_LIFECYCLE_EVENTS = {
  'close-blocked': {
    type: 'nav_attempt',
    detail: 'Tried to close the exam app without submitting.'
  },
  'shortcut-blocked': {
    type: 'shortcut',
    detail: 'Tried a blocked system shortcut in the exam app.'
  },
  'popup-blocked': {
    type: 'new_tab',
    detail: 'Tried to open another window from the exam app.'
  },
  'external-navigation-blocked': {
    type: 'nav_attempt',
    detail: 'Tried to navigate outside the exam app.'
  },
  'second-instance': {
    type: 'new_tab',
    detail: 'Tried to launch a second copy of the exam app.'
  }
};

// Turns a native lifecycle kind into a proctor event, or null when the page
// already owns that signal (or it is not a violation at all).
export function nativeLifecycleEvent(kind) {
  const hit = NATIVE_LIFECYCLE_EVENTS[String(kind || '')];
  return hit ? { type: hit.type, detail: hit.detail } : null;
}

function normalizePath(pathname) {
  const value = typeof pathname === 'string' ? pathname : '';
  if (!value.startsWith('/')) return '/';
  if (value.length <= 1) return '/';
  return value.replace(/\/+$/, '');
}

export function getActiveExamPath() {
  return activeExam?.path || '';
}

// Returns where the app must redirect when a paper is active and `pathname` is
// not that paper. An empty string means the route is allowed.
export function activeExamRedirect(pathname) {
  if (!activeExam) return '';
  const target = normalizePath(pathname);
  if (target === activeExam.path || target.startsWith(`${activeExam.path}/`)) return '';
  return activeExam.path;
}

export function onActiveExamChange(handler) {
  if (typeof handler !== 'function') return () => {};
  activeExamListeners.add(handler);
  return () => { activeExamListeners.delete(handler); };
}

// Tells the native side whether a paper is on screen. The desktop shell refuses
// to close the window while this is true; the browser ignores it. `meta` gives
// the shell enough identity (and, on first call, the page token) to prove a
// forced exit on the next launch. The token only ever travels into the main
// process; it is never exposed back to the page.
export function setExamActive(active, meta) {
  const nextActive = active === true;
  activeExam = nextActive ? { path: examPathFor(meta) } : null;
  notifyActiveExam();
  if (typeof bridge?.setExamActive !== 'function') return;
  try {
    bridge.setExamActive(nextActive, nextActive ? meta : undefined);
  } catch {
    /* the page must keep working even if the bridge fails */
  }
}

// Stamps the active-sitting marker. Called with the five-second answer sync so a
// forced-exit report can say how recently the paper was alive.
export function markShellAlive() {
  if (typeof bridge?.markAlive !== 'function') return;
  try {
    bridge.markAlive();
  } catch {
    /* best effort */
  }
}

// Native events that the page can act on: flush answers on blur/lock and report
// the shell-only observations above.
export function onShellLifecycle(handler) {
  if (typeof bridge?.onLifecycle !== 'function' || typeof handler !== 'function') {
    return () => {};
  }
  try {
    return bridge.onLifecycle(handler) || (() => {});
  } catch {
    return () => {};
  }
}

// The hidden camera monitor reports a covered, dark, frozen or disconnected
// view through the main process. Older shells and browsers do not provide this
// channel, so subscribing is a harmless no-op there.
export function onExamShellCameraWarning(handler) {
  if (typeof bridge?.onCameraWarning !== 'function' || typeof handler !== 'function') {
    return () => {};
  }
  try {
    return bridge.onCameraWarning(handler) || (() => {});
  } catch {
    return () => {};
  }
}

// Camera observations that the server records as violations (covered/dark
// camera, phone in frame) arrive here so the student sees the same
// ACTIVITY RECORDED notice as other proctoring events. The shell already
// reported the event, so the page must not report it a second time.
export function onExamShellViolation(handler) {
  if (typeof bridge?.onViolation !== 'function' || typeof handler !== 'function') {
    return () => {};
  }
  try {
    return bridge.onViolation(handler) || (() => {});
  } catch {
    return () => {};
  }
}

// The native side asks for an immediate sync (shutdown, explicit flush). The
// handler may return a promise; the shell waits for it before closing.
export function onShellFlush(handler) {
  if (typeof bridge?.onFlushRequest !== 'function' || typeof handler !== 'function') {
    return () => {};
  }
  try {
    return bridge.onFlushRequest(handler) || (() => {});
  } catch {
    return () => {};
  }
}

// A sitting marker left by a previous run (the app was force-closed while a
// paper was open). Resolves to null when there is nothing to report. The main
// process normally reports it before login; this is the fallback for a machine
// without OS token encryption, and for the account that owns the sitting.
export async function readPendingExitReport() {
  if (typeof bridge?.pendingExitReport !== 'function') return null;
  try {
    const pending = await bridge.pendingExitReport();
    return pending && typeof pending === 'object' && pending.sessionId ? pending : null;
  } catch {
    return null;
  }
}

export function clearPendingExitReport(reportId) {
  if (typeof bridge?.clearExitReport !== 'function') return;
  try {
    bridge.clearExitReport(reportId || '');
  } catch {
    /* the marker is small; a failed clear retries next launch */
  }
}
