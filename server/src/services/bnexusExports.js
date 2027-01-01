// ---------------------------------------------------------------------------
// BnexusAI real export execution.
//
// The confirmation flow needs to do more than point at the Export page: when the
// director confirms, the backend must generate the actual file. This module uses
// the existing Export Center (the same dataset definitions, field allowlists,
// school scoping and CSV escaping as the Export page) and holds the generated
// file behind a short-lived, one-time, user-bound token.
//
// No file touches disk and no token is stored in the database. The token is
// bound to the school, the authenticated user and an expiry, and is consumed by
// the download route only after the user is re-authorized.
// ---------------------------------------------------------------------------

const crypto = require('crypto');
const exportCenter = require('./exportCenter');

const TOKEN_TTL_MS = 10 * 60 * 1000;
const MAX_ROWS = 20000;
const pendingExports = new Map(); // token -> { schoolId, userId, csv, filename, count, createdAt }

function prune() {
  const now = Date.now();
  for (const [token, file] of pendingExports) {
    if (now - file.createdAt > TOKEN_TTL_MS) pendingExports.delete(token);
  }
  if (pendingExports.size > 100) {
    const oldest = [...pendingExports.entries()].sort((a, b) => a[1].createdAt - b[1].createdAt);
    oldest.slice(0, pendingExports.size - 100).forEach(([token]) => pendingExports.delete(token));
  }
}

function datasetFor(args = {}) {
  const requested = String(args.dataset || '').trim().toLowerCase();
  return requested === 'marks' ? 'marks' : 'students';
}

function filtersFor(args = {}) {
  const filters = {
    academicYear: 'all',
    grades: [],
    sections: [],
    statuses: [],
    search: ''
  };
  const grade = Number(args.grade);
  if (Number.isInteger(grade) && grade >= 0 && grade <= 12) filters.grades = [grade];
  if (args.section) filters.sections = [String(args.section).toUpperCase()];
  if (args.q) filters.search = String(args.q).trim().slice(0, 80);
  return filters;
}

/**
 * Compute the exact row count and dataset label without generating a file. Used
 * by the confirmation preview so the director sees the real scope before
 * approving.
 */
async function previewExport({ schoolId, args = {} }) {
  const datasetKey = datasetFor(args);
  const prepared = await exportCenter.prepareExport({
    schoolId,
    datasetKey,
    fields: null,
    filters: filtersFor(args)
  });
  const count = await exportCenter.countRows(prepared.dataset, prepared.ctx, prepared.filter);
  return {
    datasetKey,
    datasetLabel: prepared.dataset.label,
    count,
    fields: prepared.fields.map((field) => ({ key: field.key, label: field.label }))
  };
}

/**
 * Prepare and hold the real CSV. Returns a result envelope the confirmation
 * executor can turn into a download action.
 */
async function createExport({ schoolId, userId, args = {} }) {
  prune();
  const datasetKey = datasetFor(args);
  let prepared;
  try {
    prepared = await exportCenter.prepareExport({
      schoolId,
      datasetKey,
      fields: null,
      filters: filtersFor(args)
    });
  } catch (err) {
    return {
      ok: false,
      reason: 'invalid',
      message: err && err.message ? String(err.message) : 'The export could not be prepared.'
    };
  }

  const count = await exportCenter.countRows(prepared.dataset, prepared.ctx, prepared.filter);
  if (!count) {
    return {
      ok: false,
      reason: 'not_found',
      message: 'No records match that export scope. Adjust the grade, section or dataset and try again.'
    };
  }
  if (count > MAX_ROWS) {
    return {
      ok: false,
      reason: 'too_large',
      message: `That export has ${count.toLocaleString()} rows, above the ${MAX_ROWS.toLocaleString()}-row limit. Narrow the scope and try again.`
    };
  }

  const rows = await exportCenter.loadRows(prepared.dataset, prepared.ctx, prepared.filter);
  const projected = exportCenter.project(rows, prepared.fields);
  const csv = exportCenter.buildCsv(prepared.fields, projected);
  if (!csv || csv.length < 2) {
    return { ok: false, reason: 'not_found', message: 'The export produced no rows.' };
  }

  const filename = exportCenter.filenameFor(prepared.dataset, prepared.fields, prepared.filters, prepared.ctx, 'csv');
  const token = crypto.randomBytes(24).toString('hex');
  pendingExports.set(token, {
    schoolId: String(schoolId),
    userId: String(userId),
    csv,
    filename,
    count,
    datasetLabel: prepared.dataset.label,
    createdAt: Date.now()
  });

  return {
    ok: true,
    token,
    filename,
    count,
    datasetLabel: prepared.dataset.label
  };
}

/**
 * Consume a one-time export token. The caller must already have re-authorized
 * the user; this function only checks token ownership and expiry.
 */
function consumeExport(token, { schoolId, userId } = {}) {
  prune();
  const file = pendingExports.get(String(token || ''));
  if (!file) return null;
  if (String(file.schoolId) !== String(schoolId)) return null;
  if (String(file.userId) !== String(userId)) return null;
  pendingExports.delete(String(token));
  return file;
}

module.exports = { createExport, previewExport, consumeExport, MAX_ROWS, TOKEN_TTL_MS };
