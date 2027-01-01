// Shared input validation for every route that accepts user-supplied data.
//
// Two jobs:
//   1. Reject values that are not the type the field owns (numbers for numeric
//      fields, a real address for email fields). This is the server-side half
//      of the client guard: a form can be bypassed, the API cannot.
//   2. Normalise the accepted value (trim, lower-case email, parse integers) so
//      routes do not each hand-roll a slightly different rule.
//
// Keep this dependency free and synchronous. Routes import the helpers they
// need and turn `{ error }` into a 400 response.

// Personal/school contact addresses must end in an approved domain. The
// platform default is gmail.com, matching the product rule that every account
// email is a Gmail address. Set ALLOWED_EMAIL_DOMAINS (comma separated) to open
// this up, e.g. "gmail.com,edu.example.org".
function allowedDomains() {
  const raw = String(process.env.ALLOWED_EMAIL_DOMAINS || 'gmail.com');
  return raw
    .split(',')
    .map((d) => d.trim().toLowerCase().replace(/^@/, ''))
    .filter(Boolean);
}

const LOCAL_PART_RE = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;

function normalizeEmail(value) {
  return String(value == null ? '' : value).trim().toLowerCase();
}

function isEmailShape(email) {
  if (!email || email.length > 254) return false;
  const at = email.lastIndexOf('@');
  if (at <= 0 || at === email.length - 1) return false;
  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!local || local.length > 64 || !LOCAL_PART_RE.test(local)) return false;
  if (local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  return DOMAIN_RE.test(domain);
}

function isAllowedEmail(value) {
  const email = normalizeEmail(value);
  if (!isEmailShape(email)) return false;
  const domain = email.slice(email.lastIndexOf('@') + 1);
  return allowedDomains().includes(domain);
}

// Returns { value } on success or { error } with a message safe to show.
// Empty values are allowed unless `required` is set, so optional contact fields
// keep working (and no email is ever invented for an account that lacks one).
function validateEmail(value, { required = false } = {}) {
  const email = normalizeEmail(value);
  if (!email) {
    return required ? { error: 'Email is required.' } : { value: '' };
  }
  if (!isEmailShape(email)) return { error: 'Enter a valid email address.' };
  if (!isAllowedEmail(email)) {
    const domains = allowedDomains();
    const suffix = domains.length === 1 ? `@${domains[0]}` : domains.map((d) => `@${d}`).join(' or ');
    return { error: `Email must be a valid address ending in ${suffix}.` };
  }
  return { value: email };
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

// Trim, strip control characters and cap the length. Objects/arrays are never
// coerced with String() because that would send "[object Object]" to the DB.
function cleanText(value, maxLength = 200) {
  if (value === null || value === undefined) return '';
  if (typeof value !== 'string' && typeof value !== 'number') return '';
  const text = stripControlCharacters(String(value)).trim();
  return text.length > maxLength ? text.slice(0, maxLength) : text;
}

// Integers arrive as either JSON numbers or form strings. Reject booleans,
// objects and anything with a decimal point so "12abc" / "12.5" cannot be
// silently rounded into a grade or an age.
function validateInteger(value, { min, max, required = false, field = 'Value' } = {}) {
  if (value === '' || value === null || value === undefined) {
    return required ? { error: `${field} is required.` } : { value: null };
  }
  if (typeof value === 'boolean' || (typeof value === 'object' && value !== null)) {
    return { error: `${field} must be a whole number.` };
  }
  const text = String(value).trim();
  if (!/^-?\d+$/.test(text)) return { error: `${field} must be a whole number.` };
  const number = Number(text);
  if (!Number.isSafeInteger(number)) return { error: `${field} is not a valid number.` };
  if (min !== undefined && number < min) return { error: `${field} must be at least ${min}.` };
  if (max !== undefined && number > max) return { error: `${field} must be at most ${max}.` };
  return { value: number };
}

// Decimal-safe variant for amounts, percentages and marks.
function validateNumber(value, { min, max, required = false, field = 'Value' } = {}) {
  if (value === '' || value === null || value === undefined) {
    return required ? { error: `${field} is required.` } : { value: null };
  }
  if (typeof value === 'boolean' || (typeof value === 'object' && value !== null)) {
    return { error: `${field} must be a number.` };
  }
  const text = String(value).trim();
  if (!/^-?\d+(\.\d+)?$/.test(text)) return { error: `${field} must be a number.` };
  const number = Number(text);
  if (!Number.isFinite(number)) return { error: `${field} is not a valid number.` };
  if (min !== undefined && number < min) return { error: `${field} must be at least ${min}.` };
  if (max !== undefined && number > max) return { error: `${field} must be at most ${max}.` };
  return { value: number };
}

// Phone numbers stay as strings (leading zeros and "+" matter). Allow common
// separators but require a sensible count of digits so "abc" or a script tag is
// never stored as a phone number.
function validatePhone(value, { required = false, field = 'Phone' } = {}) {
  const text = cleanText(value, 32);
  if (!text) return required ? { error: `${field} is required.` } : { value: '' };
  if (!/^\+?[0-9][0-9 ()-]{4,30}$/.test(text)) {
    return { error: `${field} may only contain digits, spaces, +, -, and parentheses.` };
  }
  const digits = text.replace(/\D/g, '');
  if (digits.length < 6 || digits.length > 20) {
    return { error: `${field} must contain 6-20 digits.` };
  }
  return { value: text };
}

// A username is stored and compared as an opaque string. Reject non-strings
// (an object like { $ne: null } would otherwise reach Mongoose as an operator)
// and cap the length so a giant value cannot be used to exhaust server memory.
function validateUsername(value, { required = true, min = 1, max = 150 } = {}) {
  if (typeof value !== 'string') {
    return required ? { error: 'Username is required.' } : { value: '' };
  }
  const username = value.trim();
  if (!username) return required ? { error: 'Username is required.' } : { value: '' };
  if (username.length < min || username.length > max) {
    return { error: `Username must be between ${min} and ${max} characters.` };
  }
  return { value: username };
}

// Password presence/length only. Hashing/strength rules stay with each flow.
function validatePassword(value, { min = 6, max = 200, field = 'Password' } = {}) {
  if (typeof value !== 'string') return { error: `${field} is required.` };
  if (value.length < min) return { error: `${field} must be at least ${min} characters.` };
  if (value.length > max) return { error: `${field} is too long (${max} characters max).` };
  return { value };
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

module.exports = {
  allowedDomains,
  normalizeEmail,
  isEmailShape,
  isAllowedEmail,
  validateEmail,
  cleanText,
  validateInteger,
  validateNumber,
  validatePhone,
  validateUsername,
  validatePassword,
  isPlainObject
};
