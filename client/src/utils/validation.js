// Client-side mirror of server/src/utils/validation.js.
//
// The server is still the authority; these helpers make the browser reject bad
// input before a request is sent so a typo gets an immediate, field-level
// message instead of a round trip. Keep the allowed domain in sync with the
// server's ALLOWED_EMAIL_DOMAINS default.

export const EMAIL_DOMAIN = 'gmail.com';
export const EMAIL_SUFFIX = `@${EMAIL_DOMAIN}`;

const LOCAL_PART_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

export function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

export function isEmailShape(value) {
  const email = normalizeEmail(value);
  if (!email || email.length > 254) return false;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!local || local.length > 64 || !LOCAL_PART_RE.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return DOMAIN_RE.test(domain);
}

export function isAllowedEmail(value) {
  const email = normalizeEmail(value);
  return isEmailShape(email) && email.slice(email.lastIndexOf('@') + 1) === EMAIL_DOMAIN;
}

// Returns an empty string when valid, otherwise the message to show.
export function emailError(value, { required = false } = {}) {
  const email = normalizeEmail(value);
  if (!email) return required ? 'Email is required.' : '';
  if (!isEmailShape(email)) return 'Enter a valid email address.';
  if (!isAllowedEmail(email)) return `Email must be a valid address ending in ${EMAIL_SUFFIX}.`;
  return '';
}

export function integerError(value, { min, max, required = false, field = 'Value' } = {}) {
  if (value === '' || value === null || value === undefined) {
    return required ? `${field} is required.` : '';
  }
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) return `${field} must be a whole number.`;
  const number = Number(text);
  if (!Number.isSafeInteger(number)) return `${field} is not a valid number.`;
  if (min !== undefined && number < min) return `${field} must be at least ${min}.`;
  if (max !== undefined && number > max) return `${field} must be at most ${max}.`;
  return '';
}

export function numberError(value, { min, max, required = false, field = 'Value' } = {}) {
  if (value === '' || value === null || value === undefined) {
    return required ? `${field} is required.` : '';
  }
  const text = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return `${field} must be a number.`;
  const number = Number(text);
  if (!Number.isFinite(number)) return `${field} is not a valid number.`;
  if (min !== undefined && number < min) return `${field} must be at least ${min}.`;
  if (max !== undefined && number > max) return `${field} must be at most ${max}.`;
  return '';
}

export function phoneError(value, { required = false, field = 'Phone' } = {}) {
  const text = String(value == null ? '' : value).trim();
  if (!text) return required ? `${field} is required.` : '';
  if (!/^\+?[0-9][0-9 ()-]{4,30}$/.test(text)) {
    return `${field} may only contain digits, spaces, +, -, and parentheses.`;
  }
  const digits = text.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 20) return `${field} must contain 6-20 digits.`;
  return '';
}

function stripControlCharacters(text) {
  let output = '';
  for (const character of text) {
    const code = character.charCodeAt(0);
    if (code === 9 || code === 10 || code === 13) { output += character; continue; }
    if (code < 32 || code === 127) continue;
    output += character;
  }
  return output;
}

// Strip characters that have no business in a single-line text field. This is a
// convenience filter, not the XSS defence: React escapes output and the server
// sanitises rendered HTML.
export function cleanText(value, maxLength = 200) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = stripControlCharacters(String(value)).trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}
