// Native bridge for the exam shell.
//
// The web app never learns whether it is running in Electron or (later)
// Capacitor; it only sees this shape. Keep the contract stable: the Android
// shell will expose the same window.examShell object from a Capacitor plugin.
//
//   { isShell, appName, shellName, platform, version,
//     setExamActive(active, meta), markAlive(),
//     onLifecycle(handler), onFlushRequest(handler), onCameraWarning(handler),
//     onViolation(handler), pendingExitReport(), clearExitReport(reportId), retry(),
//     openConfig(), checkCamera(meta) }
//
// `appName` (alias `shellName`) is the native app's display name. The Android
// wrapper should expose the same fields (for example "EduOS One") so the web
// app can show the right identity on both platforms.

const { contextBridge, ipcRenderer } = require('electron');

function readArgument(prefix) {
  const hit = process.argv.find((arg) => arg.startsWith(prefix));
  return hit ? hit.slice(prefix.length) : '';
}

const DEFAULT_APP_NAME = 'EduOS One';

function readAppName() {
  const raw = readArgument('--exam-shell-name=');
  if (!raw) return DEFAULT_APP_NAME;
  try {
    const decoded = decodeURIComponent(raw).trim().replace(/\s+/g, ' ');
    return decoded ? decoded.slice(0, 80) : DEFAULT_APP_NAME;
  } catch {
    return DEFAULT_APP_NAME;
  }
}

const appName = readAppName();

// After a power cut or hard kill the shell reopens the sitting with the httpOnly
// cookie already restored. The web app also keeps the same JWT in localStorage
// for its WebSocket handshake, so put that copy back before any page script
// runs. Only the first real http(s) document gets it; the offline page and a
// later navigation cannot replay the token.
function restoreResumeToken() {
  if (readArgument('--exam-shell-resume-auth=') !== '1') return;
  try {
    const protocol = window.location.protocol;
    if (protocol !== 'http:' && protocol !== 'https:') return;
    const token = ipcRenderer.sendSync('exam-shell:resume-token');
    if (typeof token === 'string' && token) {
      window.localStorage.setItem('token', token);
    }
  } catch {
    /* the cookie still restores the session; the socket reconnects after login */
  }
}

restoreResumeToken();

function subscribe(channel, handler) {
  const listener = (_event, payload) => {
    try {
      handler(payload);
    } catch {
      /* a page bug must not kill the bridge */
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    try {
      ipcRenderer.removeListener(channel, listener);
    } catch {
      /* window is closing */
    }
  };
}

contextBridge.exposeInMainWorld('examShell', {
  isShell: true,
  appName,
  shellName: appName,
  platform: process.platform,
  version: readArgument('--exam-shell-version=') || '0.0.0',

  // Marks the sitting active so the window cannot be closed before submission.
  // `meta` carries the sitting identity (sessionId, examId, studentId) and the
  // page's bearer token; the main process writes a marker so a hard kill can be
  // reported on the next launch. Only the identity is ever handed back to the
  // page; the token stays in the main process.
  setExamActive(active, meta) {
    ipcRenderer.send('exam-shell:exam-active', {
      active: active === true,
      meta: active === true && meta && typeof meta === 'object' ? meta : null
    });
  },

  // Cheap liveness stamp for the exit report (called with the five-second sync).
  markAlive() {
    ipcRenderer.send('exam-shell:alive');
  },

  // 'blur' | 'focus' | 'minimize' | 'hide' | 'screen-lock' | 'suspend' |
  // 'resume' | 'session-end' | 'close-blocked' | 'shortcut-blocked' |
  // 'popup-blocked' | 'external-navigation-blocked' | 'second-instance'
  onLifecycle(handler) {
    if (typeof handler !== 'function') return () => {};
    return subscribe('exam-shell:lifecycle', handler);
  },

  // The native side asks the page to sync now (shutdown, lock, explicit flush).
  // The handler may be async; the main process is told when it settles.
  onFlushRequest(handler) {
    if (typeof handler !== 'function') return () => {};
    return subscribe('exam-shell:flush', async () => {
      try {
        await handler();
      } catch {
        /* the periodic sync will retry */
      }
      ipcRenderer.send('exam-shell:flush-done');
    });
  },

  // The hidden camera monitor tells the main process when the view is covered,
  // too dark, frozen or disconnected. The page gets the same notice so the
  // student can fix it, and a null/empty detail when the camera recovers.
  onCameraWarning(handler) {
    if (typeof handler !== 'function') return () => {};
    return subscribe('exam-shell:camera-warning', handler);
  },

  // A camera observation the server records as a violation (covered view or a
  // phone in frame). Payload: { type, detail }. The page shows the same
  // ACTIVITY RECORDED notice it uses for blur/copy/shortcut events.
  onViolation(handler) {
    if (typeof handler !== 'function') return () => {};
    return subscribe('exam-shell:violation', handler);
  },

  // A sitting marker left by a previous run. Resolves to null when there is
  // nothing to report, otherwise { reportId, sessionId, examId, studentId,
  // startedAt, lastAliveAt, exitHint, exitAt, ... }.
  pendingExitReport() {
    return ipcRenderer.invoke('exam-shell:pending-exit');
  },

  // Called after the page successfully reported the marker, so it is not sent
  // twice on the next launch.
  clearExitReport(reportId) {
    ipcRenderer.send('exam-shell:clear-exit', typeof reportId === 'string' ? reportId : '');
  },

  // Used by the local offline page to retry the server.
  retry() {
    ipcRenderer.send('exam-shell:retry');
  },

  // Opens the password-protected EduOS One configuration window. The main
  // process asks for the admin password whenever a protected file exists.
  openConfig() {
    ipcRenderer.send('exam-shell:open-config');
  },

  // Verifies that a camera is present and usable before a proctored exam opens.
  // Resolves to { ok, required, reason?, label? }. The check uses the same
  // permission path as the hidden monitor and never exposes the stream.
  checkCamera(meta) {
    return ipcRenderer
      .invoke('exam-shell:check-camera', meta && typeof meta === 'object' ? meta : null)
      .catch(() => ({ ok: false, required: true, reason: 'ipc-failed' }));
  }
});
