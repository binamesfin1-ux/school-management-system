// One document-level guard for every form field in the app.
//
// Attaching a handler to each of the ~600 inputs would be easy to miss when a
// new page is added, so this listens once at the document (capture phase) and
// applies the same rules everywhere:
//   * email fields must be a valid Gmail address (mirrors the server rule);
//   * number fields only accept digits, one leading minus and a decimal point;
//   * phone fields only accept digits and the usual separators.
// Invalid values get a native validation message, so a normal <form> submission
// is blocked before React's submit handler runs. Fields on forms marked
// noValidate still get the same guard text through the form's own validators.

import { emailError, phoneError } from './validation';

const INSTALL_FLAG = '__eduosInputGuardInstalled';

function attr(element, name) {
  return String(element.getAttribute(name) || '');
}

function isTextField(element) {
  if (!element || !element.tagName) return false;
  return element.tagName === 'INPUT' || element.tagName === 'TEXTAREA';
}

// Placeholders are deliberately not used here: a search box whose hint mentions
// "email" must stay a free-text field. Field names and the input type are stable.
function isEmailField(element) {
  if (element.dataset && element.dataset.validate === 'email') return true;
  if (element.type === 'email') return true;
  return /email/i.test(`${attr(element, 'name')} ${attr(element, 'id')} ${attr(element, 'aria-label')}`);
}

function isPhoneField(element) {
  if (element.dataset && element.dataset.validate === 'phone') return true;
  if (element.type === 'tel') return true;
  return /phone|mobile|telephone/i.test(`${attr(element, 'name')} ${attr(element, 'id')} ${attr(element, 'aria-label')}`);
}

function isNumericField(element) {
  if (element.type === 'number') return true;
  return !!(element.dataset && ['number', 'integer', 'numeric', 'decimal'].includes(element.dataset.validate));
}

function isIntegerField(element) {
  return !!(element.dataset && (element.dataset.validate === 'integer' || element.dataset.integer === 'true'));
}

function isControlledSkipped(element) {
  const type = (element.type || '').toLowerCase();
  return ['file', 'checkbox', 'radio', 'submit', 'button', 'reset', 'hidden', 'range', 'color'].includes(type);
}

function applyHints(element) {
  if (!isTextField(element) || isControlledSkipped(element)) return;
  if (isEmailField(element)) {
    element.setAttribute('inputmode', 'email');
    if (!element.getAttribute('autocomplete')) element.setAttribute('autocomplete', 'email');
    if (!element.getAttribute('maxlength')) element.setAttribute('maxlength', '254');
  } else if (isNumericField(element)) {
    element.setAttribute('inputmode', 'numeric');
  } else if (isPhoneField(element)) {
    element.setAttribute('inputmode', 'tel');
    if (!element.getAttribute('maxlength')) element.setAttribute('maxlength', '32');
  }
}

function checkField(element) {
  if (!isTextField(element) || isControlledSkipped(element)) return;
  applyHints(element);
  if (isEmailField(element)) {
    // Leave "required" to the browser; only complain about a value that exists.
    element.setCustomValidity(element.value.trim() ? emailError(element.value) : '');
  } else if (isPhoneField(element)) {
    element.setCustomValidity(phoneError(element.value));
  }
}

function blockedCharacters(element) {
  if (isNumericField(element)) {
    return isIntegerField(element) ? /[^0-9]/ : /[^0-9.-]/;
  }
  if (isPhoneField(element)) return /[^0-9+() -]/;
  if (isEmailField(element)) return /\s/;
  return null;
}

function handleBeforeInput(event) {
  const element = event.target;
  if (!isTextField(element) || isControlledSkipped(element)) return;
  if (event.data == null) return;
  const blocked = blockedCharacters(element);
  if (blocked && blocked.test(event.data)) event.preventDefault();
}

function handleInput(event) {
  const element = event.target;
  if (!isTextField(element)) return;
  checkField(element);
}

function handleFocusOut(event) {
  checkField(event.target);
}

function handlePaste(event) {
  const element = event.target;
  if (!isTextField(element) || isControlledSkipped(element)) return;
  const blocked = blockedCharacters(element);
  if (!blocked) return;
  const text = event.clipboardData ? event.clipboardData.getData('text') : '';
  if (!text || !blocked.test(text)) return;
  event.preventDefault();
  const cleaned = text.replace(new RegExp(blocked.source, 'g'), '');
  if (!cleaned) return;
  const start = element.selectionStart == null ? element.value.length : element.selectionStart;
  const end = element.selectionEnd == null ? start : element.selectionEnd;
  try {
    element.setRangeText(cleaned, start, end, 'end');
  } catch {
    // Number inputs do not support selection APIs. Use the native value setter
    // so React's value tracker still notices the change after the input event.
    const next = `${element.value.slice(0, start)}${cleaned}${element.value.slice(end)}`;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (setter) setter.call(element, next);
    else element.value = next;
  }
  element.dispatchEvent(new Event('input', { bubbles: true }));
}

export function installInputGuard() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window[INSTALL_FLAG]) return;
  window[INSTALL_FLAG] = true;
  document.addEventListener('beforeinput', handleBeforeInput, true);
  document.addEventListener('input', handleInput, true);
  document.addEventListener('change', handleInput, true);
  document.addEventListener('focusout', handleFocusOut, true);
  document.addEventListener('paste', handlePaste, true);
}

export default installInputGuard;
