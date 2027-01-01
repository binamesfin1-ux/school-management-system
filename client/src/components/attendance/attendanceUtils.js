// Shared date, status and aggregation helpers for the student attendance page.
// Everything visual reads its labels from here so the calendar, insight cards,
// history table and printed report can never describe a status differently.

export const STATUS_ORDER = [
  'present',
  'absent',
  'late',
  'excused',
  'granted_leave',
  'approved_absence'
];

export const STATUS_META = {
  present: { label: 'Present', tone: 'green', icon: 'checkCircle' },
  absent: { label: 'Absent', tone: 'red', icon: 'x' },
  late: { label: 'Late', tone: 'amber', icon: 'clock' },
  excused: { label: 'Excused', tone: 'blue', icon: 'shield' },
  granted_leave: { label: 'Permitted leave', tone: 'blue', icon: 'calendar' },
  approved_absence: { label: 'Approved absence', tone: 'blue', icon: 'fileText' }
};

export const ATTENDED_STATUSES = new Set([
  'present', 'late', 'excused', 'granted_leave', 'approved_absence'
]);

export function statusMeta(status) {
  return STATUS_META[status] || { label: String(status || 'Unknown'), tone: 'gray', icon: 'helpCircle' };
}

export function isAttended(status) {
  return ATTENDED_STATUSES.has(status);
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_SHORT = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function pad2(n) {
  return String(n).padStart(2, '0');
}

// YYYY-MM-DD in local time. Parsing and formatting deliberately avoid UTC so a
// date displayed on a phone in Addis Ababa is the date the teacher recorded.
export function ymd(date = new Date()) {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
}

export function parseYmd(value) {
  if (!value || typeof value !== 'string') return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!match) return null;
  const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return Number.isNaN(d.getTime()) ? null : d;
}

export function addDays(date, days) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  d.setDate(d.getDate() + days);
  return d;
}

export function startOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth(), 1);
}

export function endOfMonth(date = new Date()) {
  return new Date(date.getFullYear(), date.getMonth() + 1, 0);
}

// Monday-first, matching the school week. getDay() is Sunday=0, so Sunday is
// folded to 6 and everything else shifts down by one.
export function startOfWeek(date = new Date()) {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  return addDays(d, -((d.getDay() + 6) % 7));
}

export function daysBetweenYmd(from, to) {
  const a = parseYmd(from);
  const b = parseYmd(to);
  if (!a || !b) return 0;
  return Math.round((b - a) / 86400000);
}

export function formatLongDate(value) {
  const d = typeof value === 'string' ? parseYmd(value) : value;
  if (!d) return '—';
  return `${WEEKDAYS[d.getDay()]}, ${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function formatShortDate(value) {
  const d = typeof value === 'string' ? parseYmd(value) : value;
  if (!d) return '—';
  return `${d.getDate()} ${MONTHS_SHORT[d.getMonth()]} ${d.getFullYear()}`;
}

export function formatDayNumber(value) {
  const d = typeof value === 'string' ? parseYmd(value) : value;
  return d ? String(d.getDate()).padStart(2, '0') : '—';
}

export function monthLabel(value) {
  const d = typeof value === 'string' ? parseYmd(value) : value;
  if (!d) return '—';
  return `${MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

export function formatRange(from, to) {
  const a = parseYmd(from);
  const b = parseYmd(to);
  if (!a || !b) return '—';
  if (a.getTime() === b.getTime()) {
    return `${a.getDate()} ${MONTHS[a.getMonth()]} ${a.getFullYear()}`;
  }
  if (a.getFullYear() === b.getFullYear()) {
    if (a.getMonth() === b.getMonth()) {
      return `${a.getDate()}–${b.getDate()} ${MONTHS_SHORT[a.getMonth()]} ${a.getFullYear()}`;
    }
    return `${a.getDate()} ${MONTHS_SHORT[a.getMonth()]} – ${b.getDate()} ${MONTHS_SHORT[b.getMonth()]} ${b.getFullYear()}`;
  }
  return `${a.getDate()} ${MONTHS_SHORT[a.getMonth()]} ${a.getFullYear()} – ${b.getDate()} ${MONTHS_SHORT[b.getMonth()]} ${b.getFullYear()}`;
}

export function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

export function formatTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

// Six Monday-first weeks. Always 42 cells so the panel height does not jump
// between a 28-day February and a 31-day month.
export function monthMatrix(cursor) {
  const first = startOfMonth(cursor);
  const offset = (first.getDay() + 6) % 7;
  const start = addDays(first, -offset);
  return Array.from({ length: 42 }, (_, i) => addDays(start, i));
}

export function recordsByDate(records) {
  const map = new Map();
  for (const record of records || []) {
    const key = String(record.date || '').slice(0, 10);
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(record);
  }
  return map;
}

// ---- Range presets -------------------------------------------------------
// Only periods the school has actually configured are offered. A school with
// no current term gets "This month" rather than a semester button that would
// silently point at a made-up date range.
export function availableRangePresets(meta) {
  const presets = [
    { key: 'week', label: 'This week' },
    { key: 'month', label: 'This month' }
  ];
  if (meta?.semester?.startDate && meta?.semester?.endDate) {
    presets.push({ key: 'semester', label: 'This semester' });
  } else if (meta?.term?.startDate && meta?.term?.endDate) {
    presets.push({ key: 'term', label: 'This term' });
  }
  if (meta?.academicYear?.startDate && meta?.academicYear?.endDate) {
    presets.push({ key: 'year', label: 'This year' });
  }
  presets.push({ key: 'custom', label: 'Custom' });
  return presets;
}

export function rangeForPreset(key, meta, custom) {
  const today = new Date();
  if (key === 'week') {
    const start = startOfWeek(today);
    return { key, from: ymd(start), to: ymd(addDays(start, 6)) };
  }
  if (key === 'month') {
    return { key, from: ymd(startOfMonth(today)), to: ymd(endOfMonth(today)) };
  }
  if (key === 'semester' && meta?.semester) {
    return { key, from: meta.semester.startDate, to: meta.semester.endDate };
  }
  if (key === 'term' && meta?.term) {
    return { key, from: meta.term.startDate, to: meta.term.endDate };
  }
  if (key === 'year' && meta?.academicYear) {
    return { key, from: meta.academicYear.startDate, to: meta.academicYear.endDate };
  }
  if (key === 'custom' && custom?.from && custom?.to) {
    return { key, from: custom.from, to: custom.to };
  }
  return null;
}

// ---- Trend ---------------------------------------------------------------
// Buckets only days that actually hold a record. Empty buckets are skipped, not
// plotted as 0%, because an unrecorded day is unknown rather than an absence.
export function buildTrend(records, from, to) {
  const span = daysBetweenYmd(from, to) + 1;
  const mode = span <= 31 ? 'day' : span <= 120 ? 'week' : 'month';
  const buckets = new Map();

  for (const record of records || []) {
    const date = String(record.date || '').slice(0, 10);
    const parsed = parseYmd(date);
    if (!parsed) continue;

    let key;
    let label;
    if (mode === 'day') {
      key = date;
      label = `${parsed.getDate()} ${MONTHS_SHORT[parsed.getMonth()]}`;
    } else if (mode === 'week') {
      const weekStart = startOfWeek(parsed);
      key = ymd(weekStart);
      label = `Week of ${weekStart.getDate()} ${MONTHS_SHORT[weekStart.getMonth()]}`;
    } else {
      key = `${parsed.getFullYear()}-${pad2(parsed.getMonth() + 1)}`;
      label = `${MONTHS_SHORT[parsed.getMonth()]} ${parsed.getFullYear()}`;
    }

    if (!buckets.has(key)) buckets.set(key, { key, label, total: 0, attended: 0 });
    const bucket = buckets.get(key);
    bucket.total += 1;
    if (isAttended(record.status)) bucket.attended += 1;
  }

  const points = [...buckets.values()]
    .filter(b => b.total > 0)
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map(b => ({ ...b, rate: Math.round((b.attended / b.total) * 100) }));

  return { mode, points };
}

export function previousPeriodLabel(previous) {
  if (!previous?.from || !previous?.to) return '';
  const days = daysBetweenYmd(previous.from, previous.to) + 1;
  if (days <= 1) return 'the previous day';
  if (days <= 14) return `the previous ${days} days`;
  if (days <= 62) return `the previous ${Math.round(days / 7)} weeks`;
  return 'the previous period';
}
