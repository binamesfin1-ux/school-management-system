const test = require('node:test');
const assert = require('node:assert/strict');
const { isBlockedShortcut } = require('../src/shortcuts');

// Electron's Input object uses `control`, while the tests read more naturally
// with `ctrl`; translate here so both spellings cannot drift.
const key = ({ ctrl, ...overrides }) => ({
  type: 'keyDown',
  key: '',
  ...overrides,
  control: ctrl ?? overrides.control
});

test('ordinary typing is untouched', () => {
  assert.equal(isBlockedShortcut(key({ key: 'a' }), { platform: 'win32' }), false);
  assert.equal(isBlockedShortcut(key({ key: 'Enter' }), { platform: 'win32' }), false);
  assert.equal(isBlockedShortcut(key({ key: 'a', ctrl: true }), { platform: 'win32' }), false);
  assert.equal(isBlockedShortcut(key({ key: 'c', ctrl: true }), { platform: 'win32' }), false);
});

test('key-up events are never swallowed', () => {
  assert.equal(isBlockedShortcut(key({ type: 'keyUp', key: 'F12' }), { platform: 'win32' }), false);
});

test('reload, devtools, print and screen capture are blocked', () => {
  for (const k of ['F12', 'F5', 'F11', 'PrintScreen']) {
    assert.equal(isBlockedShortcut(key({ key: k }), { platform: 'win32' }), true, k);
  }
  assert.equal(isBlockedShortcut(key({ key: 'i', ctrl: true, shift: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'j', ctrl: true, shift: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'c', ctrl: true, shift: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'p', ctrl: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'q', ctrl: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 's', ctrl: true }), { platform: 'win32' }), false);
});

test('window and shell shortcuts are blocked', () => {
  assert.equal(isBlockedShortcut(key({ key: 'F4', alt: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'ArrowLeft', alt: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'ArrowRight', alt: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Escape', alt: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Space', alt: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Escape', ctrl: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Tab', alt: true }), { platform: 'win32' }), true);
});

test('the Windows key is swallowed on Windows only', () => {
  assert.equal(isBlockedShortcut(key({ key: 'Meta' }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'd', meta: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'e', meta: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Tab', meta: true }), { platform: 'win32' }), true);
  assert.equal(isBlockedShortcut(key({ key: 'Tab', meta: true }), { platform: 'darwin' }), false);
});

test('zoom shortcuts that could hide the timer are blocked', () => {
  for (const k of ['0', '+', '-', '=']) {
    assert.equal(isBlockedShortcut(key({ key: k, ctrl: true }), { platform: 'linux' }), true, k);
  }
});

test('protected configuration can relax specific shortcuts', () => {
  const options = {
    platform: 'win32',
    allowDevTools: true,
    allowReload: true,
    allowZoom: true,
    allowPrint: true
  };
  assert.equal(isBlockedShortcut(key({ key: 'F12' }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'i', ctrl: true, shift: true }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'F5' }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'r', ctrl: true }), options), false);
  assert.equal(isBlockedShortcut(key({ key: '+', ctrl: true }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'p', ctrl: true }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'w', ctrl: true }), options), true);
  assert.equal(isBlockedShortcut(key({ key: 'Tab', alt: true }), options), true);
});

test('clipboard restrictions can be configured independently', () => {
  const options = { platform: 'win32', allowCopy: false, allowCut: false, allowPaste: false };
  assert.equal(isBlockedShortcut(key({ key: 'c', ctrl: true }), options), true);
  assert.equal(isBlockedShortcut(key({ key: 'x', ctrl: true }), options), true);
  assert.equal(isBlockedShortcut(key({ key: 'v', ctrl: true }), options), true);
  assert.equal(isBlockedShortcut(key({ key: 'a', ctrl: true }), options), false);
  // The clipboard rule still applies when the shortcut master switch is off.
  assert.equal(
    isBlockedShortcut(key({ key: 'v', ctrl: true }), { ...options, blockShortcuts: false }),
    true
  );
});

test('blockShortcuts=false releases the global key block but not clipboard policy', () => {
  const options = { platform: 'win32', blockShortcuts: false };
  assert.equal(isBlockedShortcut(key({ key: 'F12' }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'a', meta: true }), options), false);
  assert.equal(isBlockedShortcut(key({ key: 'v', ctrl: true }), options), false);
});
