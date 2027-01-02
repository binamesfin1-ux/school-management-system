// Protected Exam Center configuration.
//
// Mirrors the parts of Safe Exam Browser's configuration that the desktop shell
// can actually enforce on a managed lab PC. The policy file is encrypted with a
// key derived from the admin password (scrypt + AES-256-GCM), so copying the
// file to another machine does not reveal or silently edit the settings.
//
// Electron-free on purpose: main.js owns file paths, dialogs and the OS keyring,
// while this module owns validation, defaults and encryption so everything can
// be unit tested without downloading Electron.

const crypto = require('node:crypto');
const { normalizeServerUrl, DEFAULT_SERVER_URL } = require('./policy');

const CONFIG_FILE_NAME = 'exam-center.examconfig';
const CONFIG_FORMAT = 'exam-center-config';
const CONFIG_VERSION = 1;
const MIN_ADMIN_PASSWORD_LENGTH = 8;
const MAX_ADMIN_PASSWORD_LENGTH = 200;
const MAX_FILE_BYTES = 1024 * 1024;
const MAX_ORIGINS = 20;
const MAX_PROXY_RULES = 1000;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEY_LENGTH = 32;
const SCRYPT_MAXMEM = 64 * 1024 * 1024;

const AAD = Buffer.from(`${CONFIG_FORMAT}:v${CONFIG_VERSION}`, 'utf8');

const DEFAULT_CONFIG = Object.freeze({
  version: CONFIG_VERSION,
  serverUrl: DEFAULT_SERVER_URL,
  examWindow: Object.freeze({
    kiosk: true,
    fullscreen: true,
    alwaysOnTop: true,
    hideTaskbar: true,
    lockDuringExam: true,
    blockCloseDuringExam: true,
    contentProtection: true
  }),
  browser: Object.freeze({
    blockShortcuts: true,
    allowDevTools: false,
    allowReload: false,
    allowZoom: false,
    allowPrint: false,
    allowDownloads: false,
    allowExternalNavigation: false,
    allowedOrigins: Object.freeze([])
  }),
  clipboard: Object.freeze({
    allowCopy: true,
    allowCut: true,
    allowPaste: true
  }),
  camera: Object.freeze({
    enabled: true,
    phoneDetection: true,
    coverDetection: true
  }),
  network: Object.freeze({
    proxyMode: 'system',
    proxyRules: '',
    proxyBypass: ''
  })
});

class ConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ConfigError';
    this.code = code;
  }
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback;
}

function cleanText(value, max) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function normalizeOrigins(input) {
  if (!Array.isArray(input)) return [];
  const seen = new Set();
  const out = [];
  for (const entry of input) {
    if (typeof entry !== 'string') continue;
    const origin = normalizeServerUrl(entry);
    if (!origin || seen.has(origin)) continue;
    seen.add(origin);
    out.push(origin);
    if (out.length >= MAX_ORIGINS) break;
  }
  return out;
}

function normalizeConfig(input) {
  const source = input && typeof input === 'object' ? input : {};
  const win = source.examWindow && typeof source.examWindow === 'object' ? source.examWindow : {};
  const browser = source.browser && typeof source.browser === 'object' ? source.browser : {};
  const clipboard = source.clipboard && typeof source.clipboard === 'object' ? source.clipboard : {};
  const camera = source.camera && typeof source.camera === 'object' ? source.camera : {};
  const network = source.network && typeof source.network === 'object' ? source.network : {};

  const proxyRaw = cleanText(network.proxyMode, 20).toLowerCase();
  const proxyMode = ['system', 'direct', 'fixed'].includes(proxyRaw) ? proxyRaw : 'system';

  return {
    version: CONFIG_VERSION,
    serverUrl: normalizeServerUrl(source.serverUrl) || DEFAULT_CONFIG.serverUrl,
    examWindow: {
      kiosk: bool(win.kiosk, DEFAULT_CONFIG.examWindow.kiosk),
      fullscreen: bool(win.fullscreen, DEFAULT_CONFIG.examWindow.fullscreen),
      alwaysOnTop: bool(win.alwaysOnTop, DEFAULT_CONFIG.examWindow.alwaysOnTop),
      hideTaskbar: bool(win.hideTaskbar, DEFAULT_CONFIG.examWindow.hideTaskbar),
      lockDuringExam: bool(win.lockDuringExam, DEFAULT_CONFIG.examWindow.lockDuringExam),
      blockCloseDuringExam: bool(win.blockCloseDuringExam, DEFAULT_CONFIG.examWindow.blockCloseDuringExam),
      contentProtection: bool(win.contentProtection, DEFAULT_CONFIG.examWindow.contentProtection)
    },
    browser: {
      blockShortcuts: bool(browser.blockShortcuts, DEFAULT_CONFIG.browser.blockShortcuts),
      allowDevTools: bool(browser.allowDevTools, DEFAULT_CONFIG.browser.allowDevTools),
      allowReload: bool(browser.allowReload, DEFAULT_CONFIG.browser.allowReload),
      allowZoom: bool(browser.allowZoom, DEFAULT_CONFIG.browser.allowZoom),
      allowPrint: bool(browser.allowPrint, DEFAULT_CONFIG.browser.allowPrint),
      allowDownloads: bool(browser.allowDownloads, DEFAULT_CONFIG.browser.allowDownloads),
      allowExternalNavigation: bool(
        browser.allowExternalNavigation,
        DEFAULT_CONFIG.browser.allowExternalNavigation
      ),
      allowedOrigins: normalizeOrigins(browser.allowedOrigins)
    },
    clipboard: {
      allowCopy: bool(clipboard.allowCopy, DEFAULT_CONFIG.clipboard.allowCopy),
      allowCut: bool(clipboard.allowCut, DEFAULT_CONFIG.clipboard.allowCut),
      allowPaste: bool(clipboard.allowPaste, DEFAULT_CONFIG.clipboard.allowPaste)
    },
    camera: {
      enabled: bool(camera.enabled, DEFAULT_CONFIG.camera.enabled),
      phoneDetection: bool(camera.phoneDetection, DEFAULT_CONFIG.camera.phoneDetection),
      coverDetection: bool(camera.coverDetection, DEFAULT_CONFIG.camera.coverDetection)
    },
    network: {
      proxyMode,
      proxyRules: cleanText(network.proxyRules, MAX_PROXY_RULES),
      proxyBypass: cleanText(network.proxyBypass, MAX_PROXY_RULES)
    }
  };
}

function validateConfig(input) {
  const config = normalizeConfig(input);
  const errors = [];
  const source = input && typeof input === 'object' ? input : {};

  const rawServer = typeof source.serverUrl === 'string' ? source.serverUrl.trim() : '';
  if (rawServer && !normalizeServerUrl(rawServer)) {
    errors.push('Server address must be a plain http(s) origin, for example https://exams.school.edu.et.');
  }

  const rawOrigins = source.browser && Array.isArray(source.browser.allowedOrigins)
    ? source.browser.allowedOrigins
    : [];
  for (const raw of rawOrigins) {
    if (typeof raw !== 'string' || !raw.trim()) continue;
    if (!normalizeServerUrl(raw)) {
      errors.push(`Allowed origin "${raw.trim().slice(0, 80)}" must be a plain http(s) origin.`);
    }
  }
  if (rawOrigins.length > MAX_ORIGINS) {
    errors.push(`List at most ${MAX_ORIGINS} additional allowed origins.`);
  }

  if (config.network.proxyMode === 'fixed' && !config.network.proxyRules) {
    errors.push('Proxy rules are required when the proxy mode is Fixed.');
  }
  if (config.camera.enabled && !config.camera.phoneDetection && !config.camera.coverDetection) {
    errors.push('Enable phone detection, cover detection, or turn camera monitoring off.');
  }

  return { ok: errors.length === 0, errors, config };
}

function validateAdminPassword(password) {
  if (typeof password !== 'string' || password.length === 0) {
    return 'Enter an admin password.';
  }
  if (password.length < MIN_ADMIN_PASSWORD_LENGTH) {
    return `Admin password must be at least ${MIN_ADMIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_ADMIN_PASSWORD_LENGTH) {
    return `Admin password must be at most ${MAX_ADMIN_PASSWORD_LENGTH} characters.`;
  }
  return '';
}

function decodeField(value, name) {
  if (typeof value !== 'string' || !value) {
    throw new ConfigError('INVALID_FILE', `The configuration file is missing ${name}.`);
  }
  const buffer = Buffer.from(value, 'base64');
  if (!buffer.length) {
    throw new ConfigError('INVALID_FILE', `The configuration file has an invalid ${name}.`);
  }
  return buffer;
}

function parseEnvelope(raw) {
  if (typeof raw === 'string' && raw.length > MAX_FILE_BYTES * 2) {
    throw new ConfigError('INVALID_FILE', 'The configuration file is too large.');
  }
  let record;
  try {
    record = typeof raw === 'string' ? JSON.parse(raw) : raw;
  } catch {
    throw new ConfigError('INVALID_FILE', 'This is not a valid Exam Center configuration file.');
  }
  if (!record || typeof record !== 'object'
    || record.format !== CONFIG_FORMAT
    || record.version !== CONFIG_VERSION
    || record.cipher !== 'aes-256-gcm') {
    throw new ConfigError('INVALID_FILE', 'This is not a valid Exam Center configuration file.');
  }
  const kdf = record.kdf && typeof record.kdf === 'object' ? record.kdf : {};
  if (kdf.name !== 'scrypt') {
    throw new ConfigError('INVALID_FILE', 'The configuration file uses an unsupported key derivation.');
  }
  const N = Number(kdf.N);
  const r = Number(kdf.r);
  const p = Number(kdf.p);
  const keyLength = Number(kdf.keyLength || SCRYPT_KEY_LENGTH);
  if (!Number.isInteger(N) || N < 1024 || N > 1048576 || (N & (N - 1)) !== 0
    || !Number.isInteger(r) || r < 1 || r > 32
    || !Number.isInteger(p) || p < 1 || p > 16
    || keyLength !== SCRYPT_KEY_LENGTH) {
    throw new ConfigError('INVALID_FILE', 'The configuration file has invalid encryption parameters.');
  }
  const salt = decodeField(kdf.salt, 'salt');
  if (salt.length < 8 || salt.length > 64) {
    throw new ConfigError('INVALID_FILE', 'The configuration file has an invalid salt.');
  }
  const iv = decodeField(record.iv, 'initialization vector');
  if (iv.length < 12 || iv.length > 16) {
    throw new ConfigError('INVALID_FILE', 'The configuration file has an invalid initialization vector.');
  }
  const tag = decodeField(record.tag, 'authentication tag');
  if (tag.length !== 16) {
    throw new ConfigError('INVALID_FILE', 'The configuration file has an invalid authentication tag.');
  }
  const data = decodeField(record.data, 'encrypted payload');
  if (data.length > MAX_FILE_BYTES) {
    throw new ConfigError('INVALID_FILE', 'The configuration file is too large.');
  }
  return {
    record,
    salt,
    iv,
    tag,
    data,
    kdf: { N, r, p, keyLength }
  };
}

function deriveKey(password, salt, kdf) {
  return crypto.scryptSync(Buffer.from(String(password), 'utf8'), salt, kdf.keyLength, {
    N: kdf.N,
    r: kdf.r,
    p: kdf.p,
    maxmem: SCRYPT_MAXMEM
  });
}

function createProtectedConfig(input, password) {
  const passwordError = validateAdminPassword(password);
  if (passwordError) throw new ConfigError('WEAK_PASSWORD', passwordError);
  const checked = validateConfig(input);
  if (!checked.ok) throw new ConfigError('INVALID_CONFIG', checked.errors[0]);

  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const kdf = { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P };
  const key = deriveKey(password, salt, { ...kdf, keyLength: SCRYPT_KEY_LENGTH });
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(AAD);
  const payload = Buffer.from(JSON.stringify(checked.config), 'utf8');
  const data = Buffer.concat([cipher.update(payload), cipher.final()]);
  const tag = cipher.getAuthTag();

  return {
    envelope: {
      format: CONFIG_FORMAT,
      version: CONFIG_VERSION,
      kdf: {
        name: 'scrypt',
        N: kdf.N,
        r: kdf.r,
        p: kdf.p,
        keyLength: SCRYPT_KEY_LENGTH,
        salt: salt.toString('base64')
      },
      cipher: 'aes-256-gcm',
      iv: iv.toString('base64'),
      tag: tag.toString('base64'),
      data: data.toString('base64')
    },
    key
  };
}

function decryptEnvelopeWithKey(parsed, key) {
  if (!Buffer.isBuffer(key) || key.length !== SCRYPT_KEY_LENGTH) {
    throw new ConfigError('INVALID_KEY', 'The cached configuration key is invalid.');
  }
  let plaintext;
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, parsed.iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(parsed.tag);
    plaintext = Buffer.concat([decipher.update(parsed.data), decipher.final()]);
  } catch {
    throw new ConfigError('INVALID_KEY', 'The configuration file could not be decrypted.');
  }
  let payload;
  try {
    payload = JSON.parse(plaintext.toString('utf8'));
  } catch {
    throw new ConfigError('INVALID_FILE', 'The configuration file contains invalid JSON.');
  }
  return normalizeConfig(payload);
}

function decryptConfigWithKey(raw, key) {
  const parsed = parseEnvelope(raw);
  return decryptEnvelopeWithKey(parsed, key);
}

function unlockProtectedConfig(raw, password) {
  if (typeof password !== 'string' || password.length === 0) {
    throw new ConfigError('INVALID_PASSWORD', 'Enter the admin password.');
  }
  const parsed = parseEnvelope(raw);
  const key = deriveKey(password, parsed.salt, parsed.kdf);
  try {
    const config = decryptEnvelopeWithKey(parsed, key);
    return { config, key, envelope: parsed.record };
  } catch {
    throw new ConfigError(
      'INVALID_PASSWORD',
      'The admin password is incorrect or the configuration file was modified.'
    );
  }
}

function serializeEnvelope(envelope) {
  return `${JSON.stringify(envelope, null, 2)}\n`;
}

module.exports = {
  CONFIG_FILE_NAME,
  CONFIG_FORMAT,
  CONFIG_VERSION,
  MIN_ADMIN_PASSWORD_LENGTH,
  MAX_ADMIN_PASSWORD_LENGTH,
  MAX_FILE_BYTES,
  DEFAULT_CONFIG,
  ConfigError,
  normalizeConfig,
  validateConfig,
  validateAdminPassword,
  parseEnvelope,
  createProtectedConfig,
  decryptConfigWithKey,
  unlockProtectedConfig,
  serializeEnvelope
};
