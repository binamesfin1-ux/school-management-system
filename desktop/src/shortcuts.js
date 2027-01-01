// Keyboard escape hatches for the exam shell.
//
// Electron-free so the rules can be unit tested and reused by the Android
// shell. `before-input-event` only sees keys Chromium is allowed to see; Alt+Tab
// and the Windows key are handled separately with globalShortcut in main.js.
// Everything here is enforced from the protected configuration; defaults keep
// the original strict shell behaviour.

const ALWAYS_BLOCKED_KEYS = new Set([
  'f11',         // leave fullscreen/kiosk
  'printscreen', // screen capture
  'insert'       // some capture tools bind this while focused
]);

const BLOCKED_CTRL_KEYS = new Set([
  'n', 't', 'w', 'q', 'u'
]);

const BLOCKED_CTRL_SHIFT_KEYS = new Set(['escape']);

// Keys the window keeps for itself while a paper is open. `meta` is the Windows
// key on Windows; on macOS it is Cmd, so it is only treated as an OS key there.
function isBlockedShortcut(input, options = {}) {
  const {
    platform = process.platform,
    blockShortcuts = true,
    allowDevTools = false,
    allowReload = false,
    allowZoom = false,
    allowPrint = false,
    allowCopy = true,
    allowCut = true,
    allowPaste = true
  } = options || {};

  if (!input || input.type !== 'keyDown') return false;
  const key = String(input.key || '').toLowerCase();
  if (!key) return false;

  const ctrl = !!input.control;
  const meta = !!input.meta;
  const alt = !!input.alt;
  const shift = !!input.shift;

  // Clipboard policy is independent of the shortcut master switch: an admin can
  // allow normal browser shortcuts while still forbidding copy/cut/paste.
  if (ctrl && !alt && !meta && !shift) {
    if (key === 'c' && !allowCopy) return true;
    if (key === 'x' && !allowCut) return true;
    if (key === 'v' && !allowPaste) return true;
  }

  if (!blockShortcuts) return false;

  if (key === 'f12') return !allowDevTools;
  if (key === 'f5') return !allowReload;
  if (ALWAYS_BLOCKED_KEYS.has(key)) return true;

  // Ctrl+Shift+I/J/C are devtools; Ctrl+Shift+Esc is Task Manager.
  if (ctrl && shift && ['i', 'j', 'c'].includes(key)) return !allowDevTools;
  if (ctrl && shift && BLOCKED_CTRL_SHIFT_KEYS.has(key)) return true;
  // Ctrl+P opens print; Ctrl+R reloads; zoom shortcuts hide the timer.
  if (ctrl && key === 'p') return !allowPrint;
  if (ctrl && key === 'r') return !allowReload;
  if (ctrl && ['0', '+', '-', '='].includes(key)) return !allowZoom;
  // Ctrl+N/T/W/Q/U stay blocked: new window/tab, close, quit and view-source.
  if (ctrl && BLOCKED_CTRL_KEYS.has(key)) return true;

  // Alt+F4 (close), Alt+Tab (app switch), Alt+Left/Right (back/forward),
  // Alt+Esc (cycle windows), Alt+Space (window menu).
  if (alt && ['f4', 'tab', 'arrowleft', 'arrowright', 'escape', 'space'].includes(key)) return true;
  // Ctrl+Esc is the Start menu; Ctrl+Shift+Esc is Task Manager.
  if (ctrl && key === 'escape') return true;
  // Ctrl+Alt+Del cannot be intercepted, but keep the rule for completeness.
  if (ctrl && alt && key === 'delete') return true;
  // The Windows key and its system combinations (Win+D/E/R/L/Tab/Space).
  if (platform === 'win32' && (meta || key === 'meta' || key === 'os')) return true;
  return false;
}

module.exports = { isBlockedShortcut };
