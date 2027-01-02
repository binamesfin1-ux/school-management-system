const test = require('node:test');
const assert = require('node:assert/strict');
const {
  CONFIG_FORMAT,
  DEFAULT_CONFIG,
  ConfigError,
  normalizeConfig,
  validateConfig,
  validateAdminPassword,
  createProtectedConfig,
  decryptConfigWithKey,
  unlockProtectedConfig,
  serializeEnvelope
} = require('../src/config');

const PASSWORD = 'correct-horse-battery';
const sampleConfig = () => normalizeConfig({
  serverUrl: 'https://exams.school.edu.et/',
  examWindow: { kiosk: false, alwaysOnTop: true },
  browser: {
    allowDownloads: true,
    allowedOrigins: ['https://sso.school.edu.et/path', 'https://sso.school.edu.et']
  },
  clipboard: { allowCopy: false, allowPaste: false },
  camera: { enabled: true, phoneDetection: true, coverDetection: false },
  network: { proxyMode: 'fixed', proxyRules: 'http=127.0.0.1:3128;https=127.0.0.1:3128' }
});

test('defaults preserve the existing strict exam shell behaviour', () => {
  const defaults = normalizeConfig({});
  assert.deepEqual(defaults, JSON.parse(JSON.stringify(DEFAULT_CONFIG)));
  assert.equal(defaults.serverUrl, 'https://school-management-system-beta-umber.vercel.app');
  assert.equal(defaults.examWindow.kiosk, true);
  assert.equal(defaults.examWindow.blockCloseDuringExam, true);
  assert.equal(defaults.browser.blockShortcuts, true);
  assert.equal(defaults.browser.allowDevTools, false);
  assert.equal(defaults.browser.allowDownloads, false);
  assert.equal(defaults.camera.enabled, true);
  assert.equal(defaults.camera.phoneDetection, true);
  assert.equal(defaults.camera.coverDetection, true);
  assert.equal(defaults.network.proxyMode, 'system');
});

test('normalizes origins, booleans and malformed values safely', () => {
  const config = normalizeConfig({
    serverUrl: 'https://Exams.School.edu.et/app?x=1#hash',
    examWindow: { kiosk: 'yes', fullscreen: false },
    browser: {
      allowDevTools: 'true',
      allowedOrigins: ['not a url', 'https://A.example/path', 'https://a.example', 'javascript:alert(1)']
    },
    network: { proxyMode: 'bogus', proxyRules: '  http=127.0.0.1:3128  ' },
    camera: { enabled: false }
  });
  assert.equal(config.serverUrl, 'https://exams.school.edu.et');
  assert.equal(config.examWindow.kiosk, true);
  assert.equal(config.examWindow.fullscreen, false);
  assert.equal(config.browser.allowDevTools, false);
  assert.deepEqual(config.browser.allowedOrigins, ['https://a.example']);
  assert.equal(config.network.proxyMode, 'system');
  assert.equal(config.network.proxyRules, 'http=127.0.0.1:3128');
  assert.equal(config.camera.enabled, false);
  assert.equal(config.camera.phoneDetection, true);
});

test('validation rejects bad server/origin/proxy/camera combinations', () => {
  assert.equal(validateConfig(sampleConfig()).ok, true);
  assert.equal(validateConfig({ serverUrl: 'ftp://school.example' }).ok, false);
  assert.equal(validateConfig({ browser: { allowedOrigins: ['file:///etc/passwd'] } }).ok, false);
  assert.equal(validateConfig({ network: { proxyMode: 'fixed', proxyRules: '' } }).ok, false);
  assert.equal(validateConfig({
    camera: { enabled: true, phoneDetection: false, coverDetection: false }
  }).ok, false);
  assert.equal(validateConfig({
    camera: { enabled: false, phoneDetection: false, coverDetection: false }
  }).ok, true);
});

test('admin password requires a reasonable minimum length', () => {
  assert.match(validateAdminPassword(''), /Enter/);
  assert.match(validateAdminPassword('short'), /at least 8/);
  assert.equal(validateAdminPassword('long-enough-pass'), '');
});

test('protected config round-trips through password encryption', () => {
  const config = sampleConfig();
  const { envelope, key } = createProtectedConfig(config, PASSWORD);
  assert.equal(envelope.format, CONFIG_FORMAT);
  assert.equal(envelope.cipher, 'aes-256-gcm');
  assert.equal(Buffer.from(envelope.data, 'base64').includes(Buffer.from('serverUrl')), false);

  const raw = serializeEnvelope(envelope);
  assert.equal(decryptConfigWithKey(raw, key).serverUrl, config.serverUrl);
  const opened = unlockProtectedConfig(raw, PASSWORD);
  assert.deepEqual(opened.config, config);
  assert.equal(opened.key.length, 32);
  assert.deepEqual(opened.envelope, envelope);
});

test('wrong password and tampering are rejected', () => {
  const { envelope } = createProtectedConfig(sampleConfig(), PASSWORD);
  assert.throws(
    () => unlockProtectedConfig(serializeEnvelope(envelope), 'wrong-password'),
    (err) => err instanceof ConfigError && err.code === 'INVALID_PASSWORD'
  );

  const tampered = {
    ...envelope,
    data: Buffer.from('tampered payload').toString('base64')
  };
  assert.throws(
    () => unlockProtectedConfig(serializeEnvelope(tampered), PASSWORD),
    (err) => err instanceof ConfigError && err.code === 'INVALID_PASSWORD'
  );

  const modifiedEnvelope = { ...envelope, format: 'something-else' };
  assert.throws(
    () => unlockProtectedConfig(JSON.stringify(modifiedEnvelope), PASSWORD),
    (err) => err instanceof ConfigError && err.code === 'INVALID_FILE'
  );
});

test('rejects weak passwords and invalid settings when encrypting', () => {
  assert.throws(
    () => createProtectedConfig(sampleConfig(), 'short'),
    (err) => err instanceof ConfigError && err.code === 'WEAK_PASSWORD'
  );
  assert.throws(
    () => createProtectedConfig({ network: { proxyMode: 'fixed', proxyRules: '' } }, PASSWORD),
    (err) => err instanceof ConfigError && err.code === 'INVALID_CONFIG'
  );
});
