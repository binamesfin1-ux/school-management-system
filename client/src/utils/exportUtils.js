// Helpers shared by the School Data Export Center and its configuration wizard.
//
// Everything here is about the browser side of a download: turning a Blob into a
// real file, recovering the server's filename, and reading the server's JSON
// error out of a blob response. No dataset names, filters or counts are decided
// here -- the server owns those.

// Revoke the object URL only after the browser has had time to start the
// download. Revoking immediately can cancel it in some browsers.
const REVOKE_DELAY_MS = 10000;

export function saveBlob(blob, filename) {
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename || 'export';
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => window.URL.revokeObjectURL(url), REVOKE_DELAY_MS);
}

function contentDisposition(headers) {
  if (!headers) return '';
  if (typeof headers.get === 'function') {
    return headers.get('content-disposition') || '';
  }
  return headers['content-disposition'] || headers['Content-Disposition'] || '';
}

/**
 * The server sets Content-Disposition. Cross-origin responses do not expose it
 * unless CORS allows it, so callers always pass an honest fallback name.
 */
export function filenameFromHeaders(headers, fallback) {
  const header = contentDisposition(headers);
  if (!header) return fallback;
  const utf8 = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8) {
    try {
      return decodeURIComponent(utf8[1].trim().replace(/^"|"$/g, '')) || fallback;
    } catch {
      /* fall through to the plain filename */
    }
  }
  const plain = /filename="?([^";]+)"?/i.exec(header);
  return plain ? (plain[1].trim() || fallback) : fallback;
}

export function safeFilenamePart(value, fallback = 'all-years') {
  const cleaned = String(value == null ? '' : value)
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || fallback;
}

/**
 * Mirrors the server's filename shape. Used when the browser cannot read the
 * Content-Disposition header (cross-origin download) or for a failed response.
 */
export function buildFallbackFilename(datasetKey, filters, format) {
  const year = !filters || filters.academicYear === 'all' || !filters.academicYear
    ? 'all-years'
    : filters.academicYear === 'current' ? 'current-year' : filters.academicYear;
  const grades = filters && Array.isArray(filters.grades) && filters.grades.length
    ? `-grade${filters.grades.join('-')}`
    : '';
  return `${safeFilenamePart(datasetKey, 'export')}_${safeFilenamePart(year)}${safeFilenamePart(grades, '')}.${format || 'csv'}`;
}

/**
 * A blob response hides the server's JSON error. This reads it back so the
 * person sees "No records match the selected filters" instead of "Request
 * failed". Non-axios/network failures keep their own message.
 */
export async function exportErrorMessage(err, fallback = 'The export could not be generated. Please try again.') {
  const data = err && err.response && err.response.data;
  if (data && typeof Blob !== 'undefined' && data instanceof Blob) {
    try {
      const text = await data.text();
      const parsed = JSON.parse(text);
      if (parsed && typeof parsed.error === 'string' && parsed.error) return parsed.error;
    } catch {
      /* the response body was not JSON; use the status-based message */
    }
  }
  if (data && typeof data === 'object' && typeof data.error === 'string' && data.error) {
    return data.error;
  }
  const status = err && err.response && err.response.status;
  if (status === 401) return 'Your session has expired. Sign in again, then retry the export.';
  if (status === 403) return 'You do not have permission to export this data.';
  if (status === 413) return 'This export is too large. Narrow the filters or choose CSV.';
  if (err && (err.code === 'ERR_NETWORK' || !err.response)) {
    return 'The server could not be reached. Check your connection and try again.';
  }
  return (err && err.message) || fallback;
}

export function formatNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString() : '0';
}

export function formatWhen(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString(undefined, {
    year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}
