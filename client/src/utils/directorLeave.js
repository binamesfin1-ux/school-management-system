// Helpers for the director's leave-management workspace. Everything here is
// derived from authorised API rows; no summary or calendar event is invented.

export const DIRECTOR_TYPE_META = {
  leave: {
    value: 'leave',
    label: 'Leave',
    shortLabel: 'Leave',
    icon: 'calendar',
    tone: 'blue'
  },
  reason: {
    value: 'reason',
    label: 'Absence reason',
    shortLabel: 'Reason',
    icon: 'fileText',
    tone: 'violet'
  },
  sick_card: {
    value: 'sick_card',
    label: 'Sick card',
    shortLabel: 'Sick card',
    icon: 'camera',
    tone: 'amber'
  }
};

export const DIRECTOR_STATUS_META = {
  pending_approval: {
    key: 'pending_approval',
    label: 'Pending approval',
    shortLabel: 'Pending',
    tone: 'warning'
  },
  pending: {
    key: 'pending',
    label: 'Awaiting parent',
    shortLabel: 'Awaiting parent',
    tone: 'info'
  },
  approved: {
    key: 'approved',
    label: 'Approved',
    shortLabel: 'Approved',
    tone: 'success'
  },
  rejected: {
    key: 'rejected',
    label: 'Rejected',
    shortLabel: 'Rejected',
    tone: 'danger'
  }
};

export const DIRECTOR_ROLE_LABELS = {
  admin: 'Director',
  director: 'Director',
  academics: 'Academic office',
  registrar: 'Registrar',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  cafeteria_manager: 'Cafeteria manager'
};

export const DIRECTOR_SORT_OPTIONS = [
  { value: 'submitted-desc', label: 'Newest submission' },
  { value: 'submitted-asc', label: 'Oldest submission' },
  { value: 'start-asc', label: 'Leave start (soonest)' },
  { value: 'start-desc', label: 'Leave start (latest)' }
];

function pad(value) {
  return String(value).padStart(2, '0');
}

export function parseDateOnly(value) {
  const raw = String(value == null ? '' : value).trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) return null;
  const [year, month, day] = raw.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  ) return null;
  return date;
}

export function todayKey(now = new Date()) {
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

export function addDaysKey(value, days) {
  const date = parseDateOnly(value);
  if (!date) return value;
  date.setUTCDate(date.getUTCDate() + Number(days || 0));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

export function monthKeyFor(value = new Date()) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return todayKey().slice(0, 7);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}`;
}

export function shiftMonth(monthKey, delta) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) return monthKeyFor();
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1 + Number(delta || 0), 1));
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}`;
}

export function monthLabel(monthKey) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  if (!match) return '';
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
  return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
}

export function monthGrid(monthKey, today = todayKey()) {
  const match = /^(\d{4})-(\d{2})$/.exec(String(monthKey || ''));
  const now = new Date();
  const year = match ? Number(match[1]) : now.getFullYear();
  const month = match ? Number(match[2]) - 1 : now.getMonth();
  const first = new Date(Date.UTC(year, month, 1));
  const gridStart = new Date(first);
  gridStart.setUTCDate(gridStart.getUTCDate() - first.getUTCDay());
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart);
    date.setUTCDate(date.getUTCDate() + index);
    const key = `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
    return {
      key,
      day: date.getUTCDate(),
      inMonth: date.getUTCMonth() === month && date.getUTCFullYear() === year,
      isToday: key === today,
      isWeekend: date.getUTCDay() === 0 || date.getUTCDay() === 6
    };
  });
}

export function formatDate(value) {
  if (!value) return '';
  const dateOnly = parseDateOnly(value);
  if (dateOnly) {
    return dateOnly.toLocaleDateString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      timeZone: 'UTC'
    });
  }
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function formatDateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  });
}

export function leaveDayCount(request) {
  if (!request) return 0;
  const start = parseDateOnly(request.fromDate);
  const end = parseDateOnly(request.toDate || request.fromDate);
  if (!start || !end || end < start) return 0;
  return Math.floor((end - start) / 86400000) + 1;
}

export function durationLabel(request) {
  const days = leaveDayCount(request);
  if (!days) return '';
  return days === 1 ? '1 day' : `${days} days`;
}

export function dateRangeLabel(request) {
  if (!request || !request.fromDate) return 'Dates not recorded';
  const end = request.toDate || request.fromDate;
  if (end === request.fromDate) return formatDate(request.fromDate);
  return `${formatDate(request.fromDate)} – ${formatDate(end)}`;
}

export function typeMeta(type) {
  return DIRECTOR_TYPE_META[type] || {
    value: type,
    label: String(type || 'Request').replace(/_/g, ' '),
    shortLabel: String(type || 'Request').replace(/_/g, ' '),
    icon: 'fileText',
    tone: 'neutral'
  };
}

export function statusMeta(status) {
  return DIRECTOR_STATUS_META[status] || {
    key: status || 'unknown',
    label: String(status || 'Unknown').replace(/_/g, ' '),
    shortLabel: String(status || 'Unknown').replace(/_/g, ' '),
    tone: 'neutral'
  };
}

export function roleLabel(role) {
  return DIRECTOR_ROLE_LABELS[role] || String(role || 'Staff').replace(/_/g, ' ');
}

export function initials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function timestamp(value) {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isNaN(time) ? 0 : time;
}

function searchText(request) {
  return [
    request.requestedByName,
    request.studentName,
    request.requesterRole,
    roleLabel(request.requesterRole),
    request.requesterDepartment,
    typeMeta(request.type).label,
    statusMeta(request.status).label,
    request.reason,
    request.fromDate,
    request.toDate
  ].filter(Boolean).join(' ').toLowerCase();
}

export function filterDirectorRequests(requests = [], {
  status = 'all',
  query = '',
  type = 'all',
  fromDate = '',
  toDate = '',
  sort = 'submitted-desc'
} = {}) {
  const term = String(query || '').trim().toLowerCase();
  const list = requests.filter((request) => {
    if (status !== 'all' && request.status !== status) return false;
    if (type !== 'all' && request.type !== type) return false;
    if (fromDate && String(request.toDate || request.fromDate || '') < fromDate) return false;
    if (toDate && String(request.fromDate || '') > toDate) return false;
    if (term && !searchText(request).includes(term)) return false;
    return true;
  });

  return list.sort((a, b) => {
    if (sort === 'submitted-asc') return timestamp(a.createdAt) - timestamp(b.createdAt);
    if (sort === 'start-asc') {
      return String(a.fromDate || '').localeCompare(String(b.fromDate || ''))
        || timestamp(b.createdAt) - timestamp(a.createdAt);
    }
    if (sort === 'start-desc') {
      return String(b.fromDate || '').localeCompare(String(a.fromDate || ''))
        || timestamp(b.createdAt) - timestamp(a.createdAt);
    }
    return timestamp(b.createdAt) - timestamp(a.createdAt);
  });
}

export function groupCalendarEvents(events = []) {
  const map = new Map();
  events.forEach((event) => {
    const start = parseDateOnly(event.fromDate);
    const end = parseDateOnly(event.toDate || event.fromDate);
    if (!start || !end || end < start) return;
    const cursor = new Date(start);
    let guard = 0;
    while (cursor <= end && guard < 366) {
      const key = `${cursor.getUTCFullYear()}-${pad(cursor.getUTCMonth() + 1)}-${pad(cursor.getUTCDate())}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(event);
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      guard += 1;
    }
  });
  return map;
}

export function calendarEventTone(event) {
  return event?.status === 'approved' ? 'approved' : 'pending';
}

export function countActiveFilters({ query, type, fromDate, toDate }) {
  return [query, type !== 'all' ? type : '', fromDate, toDate].filter(Boolean).length;
}
