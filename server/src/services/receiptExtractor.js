// Receipt / payment-confirmation extraction.
// Handles text extracted from a photo or PDF of a bank / mobile-money payment
// confirmation (TeleBirr, CBE Birr, Abyssinia, Awash, Dashen, etc.) and turns it
// into structured fields so the platform can verify a payment quickly.
//
// Input is plain text (OCR / PDF text). Image OCR can be provided by feeding
// tesseract output into extractFromText — see extractFromFile for the hook.

function providerFromText(text) {
  const t = text.toLowerCase();
  if (t.includes('telebirr') || t.includes('tele birr') || t.includes('telebirr')) return 'TeleBirr';
  if (t.includes('cbe birr') || t.includes('cbe bir') || (t.includes('cbe') && t.includes('birr'))) return 'CBE Birr';
  if (t.includes('abyssinia') || t.includes('abay')) return 'Abyssinia Bank';
  if (t.includes('awash')) return 'Awash Bank';
  if (t.includes('dashen')) return 'Dashen Bank';
  if (t.includes('bank of abyssinia') || t.includes('boa')) return 'Bank of Abyssinia';
  if (t.includes('bank')) return 'Bank';
  return '';
}

// Extract an Ethiopian Birr amount written as digits (e.g. "1,500.00", "1500").
function extractAmount(text) {
  const t = text.replace(/[\u00A0]/g, ' ');

  // digit patterns: "1,500.00", "1500.00", " 1500 ", "1,500"
  const re = /(?:ETB|Birr|Br)\s*[:=]?\s*([\d,]+(?:\.\d{1,2})?)/i;
  let m = t.match(re);
  if (m && m[1]) {
    const val = parseFloat(m[1].replace(/,/g, ''));
    if (!isNaN(val)) return { amount: val, raw: m[1] };
  }

  m = t.match(/([\d,]+(?:\.\d{1,2})?)\s*(?:ETB|Birr|Br)/i);
  if (m && m[1]) {
    const val = parseFloat(m[1].replace(/,/g, ''));
    if (!isNaN(val)) return { amount: val, raw: m[1] };
  }

  return { amount: null, raw: '' };
}

// Extract a date from common formats: YYYY-MM-DD, DD/MM/YYYY, DD.MM.YYYY,
// "23 Mar 2025", "23/03/2025 14:55".
function extractDate(text) {
  const m = text.match(/(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/) ||
            text.match(/(\d{1,2})[/.](\d{1,2})[/.](\d{4})/) ||
            text.match(/(\d{1,2})\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\w*\s+(\d{4})/i);
  if (!m) return { date: null, raw: '' };
  let y, mo, d;
  if (/^\d{4}/.test(m[0]) || m[1].length === 4) {
    y = parseInt(m[1], 10); mo = parseInt(m[2], 10); d = parseInt(m[3], 10);
  } else if (/\d{4}/.test(m[3])) {
    d = parseInt(m[1], 10);
    const mon = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
    mo = mon[(m[2] || '').toLowerCase().slice(0, 3)] || parseInt(m[2], 10);
    y = parseInt(m[3], 10);
  } else {
    d = parseInt(m[1], 10); mo = parseInt(m[2], 10); y = parseInt(m[3], 10);
  }
  const date = new Date(y, (mo || 1) - 1, d || 1);
  if (isNaN(date)) return { date: null, raw: m[0] };
  return { date, raw: m[0] };
}

// Reference / transaction numbers: continuous digits or digits separated by spaces/dashes.
function extractReference(text) {
  const m = text.match(/(?:ref(?:erence)?|txn|transaction|trx|receipt|rrn|id)[^A-Za-z0-9]{0,10}([A-Z0-9][A-Z0-9\- ]{5,30})/i);
  if (m) return { reference: m[1].replace(/\s+/g, ''), raw: m[0] };
  const m2 = text.match(/\b\d{8,}\b/);
  if (m2) return { reference: m2[0], raw: m2[0] };
  return { reference: '', raw: '' };
}

// A phone number looks like an Ethiopian number: 09XXXXXXXX or +251XXXXXXXXX.
function extractPhone(text) {
  const m = text.match(/(?:\+?251|0)9\d{8}/);
  if (m) return m[0];
  const m2 = text.match(/\b(09|07)\d{8}\b/);
  return m2 ? m2[0] : '';
}

function extractSender(text) {
  const m = text.match(/(?:from|sender|paid by)[:\s]+([A-Za-z][A-Za-z .'-]{2,40})/i);
  if (m) return m[1].trim();
  return '';
}

function extractPurpose(text) {
  const m = text.match(/(?:purpose|for|reference|narration|remark)[:\s]+([A-Za-z0-9][A-Za-z0-9 ._-]{2,60})/i);
  return m ? m[1].trim() : '';
}

function extractFromText(text) {
  const t = String(text || '');
  const amount = extractAmount(t);
  const date = extractDate(t);
  const ref = extractReference(t);
  return {
    provider: providerFromText(t),
    amount: amount.amount,
    amountRaw: amount.raw,
    date: date.date ? date.date.toISOString() : null,
    dateRaw: date.raw,
    reference: ref.reference,
    referenceRaw: ref.raw,
    senderName: extractSender(t),
    senderPhone: extractPhone(t),
    purpose: extractPurpose(t),
    rawText: t.slice(0, 4000),
    confidence: amount.amount && date.date && ref.reference ? 'high' : (amount.amount || date.date ? 'medium' : 'low')
  };
}

module.exports = { extractFromText, extractAmount, extractDate, extractReference, providerFromText };
