// Data-only helpers for the Absence & Leave Center. Every summary, filter and
// timeline here is derived from the authenticated API response; nothing is
// invented to make the page look busier.

export const MAX_REASON_LENGTH = 2000;
export const MAX_RANGE_DAYS = 366;
export const MAX_FILE_MB = 5;
// Kept as an alias for components written before supporting documents were
// widened from photos to PDF/JPG/PNG.
export const MAX_SICK_CARD_MB = MAX_FILE_MB;

export const ABSENCE_EXPLANATION = 'absence_explanation';
export const LEAVE_PERMISSION = 'leave_permission';

export const REQUEST_TYPES = [
  {
    value: ABSENCE_EXPLANATION,
    label: 'Absence Explanation',
    workflowLabel: 'Explain an Absence',
    shortLabel: 'Explanation',
    icon: 'fileText',
    blurb: 'Explain an absence that has already happened.',
    action: 'Submit absence explanation',
    requiresFile: false,
    dateRule: 'past',
    help: 'Use this for a day you were already away. The attendance record stays an absence and is classified by the reason you choose.'
  },
  {
    value: LEAVE_PERMISSION,
    label: 'Leave Permission',
    workflowLabel: 'Request Leave Permission',
    shortLabel: 'Leave',
    icon: 'calendar',
    blurb: 'Ask for permission before you are away.',
    action: 'Request leave permission',
    requiresFile: false,
    dateRule: 'future',
    help: 'Use this before a planned absence. If approved, applicable school days are marked as permitted leave.'
  }
];

// Legacy values are still accepted from cached clients and old records. They
// resolve to one of the two canonical workflows rather than creating a third.
const LEGACY_TYPE_ALIASES = {
  reason: ABSENCE_EXPLANATION,
  sick_card: ABSENCE_EXPLANATION,
  leave: LEAVE_PERMISSION
};

export const TYPE_BY_VALUE = REQUEST_TYPES.reduce((acc, type) => {
  acc[type.value] = type;
  return acc;
}, { ...LEGACY_TYPE_ALIASES });

export const REASON_CATEGORIES = [
  {
    value: 'sick_medical',
    label: 'Sick / Medical',
    shortLabel: 'Sick',
    icon: 'heart',
    description: 'Illness, a medical appointment, or hospital care.',
    allowsDocument: true
  },
  {
    value: 'family_emergency',
    label: 'Family Emergency',
    shortLabel: 'Family emergency',
    icon: 'alertCircle',
    description: 'An urgent family situation that needed you at home.',
    allowsDocument: false
  },
  {
    value: 'personal_reasons',
    label: 'Personal Reasons',
    shortLabel: 'Personal',
    icon: 'user',
    description: 'A personal matter that could not be scheduled outside school.',
    allowsDocument: false
  },
  {
    value: 'family_reasons',
    label: 'Family Reasons',
    shortLabel: 'Family',
    icon: 'users',
    description: 'A planned family commitment or responsibility.',
    allowsDocument: false
  },
  {
    value: 'bereavement',
    label: 'Bereavement',
    shortLabel: 'Bereavement',
    icon: 'heart',
    description: 'The death of a family member or someone close to you.',
    allowsDocument: false
  },
  {
    value: 'other',
    label: 'Other',
    shortLabel: 'Other',
    icon: 'fileText',
    description: 'A reason that does not fit the other categories.',
    allowsDocument: false
  }
];

export const REASON_CATEGORY_BY_VALUE = Object.fromEntries(
  REASON_CATEGORIES.map((category) => [category.value, category])
);

export const STATUS_META = {
  pending: {
    key: 'pending',
    label: 'Awaiting parent',
    shortLabel: 'Pending',
    tone: 'info',
    description: 'Your parent needs to respond before the school can review this request.'
  },
  pending_approval: {
    key: 'pending_approval',
    label: 'Pending review',
    shortLabel: 'Pending',
    tone: 'warning',
    description: 'This request is still open. A decision will appear here after school review.'
  },
  approved: {
    key: 'approved',
    label: 'Approved',
    shortLabel: 'Approved',
    tone: 'success',
    description: 'The school approved this request.'
  },
  rejected: {
    key: 'rejected',
    label: 'Declined',
    shortLabel: 'Declined',
    tone: 'danger',
    description: 'The school declined this request. Your attendance record was not changed.'
  },
  revoked: {
    key: 'revoked',
    label: 'Revoked',
    shortLabel: 'Revoked',
    tone: 'neutral',
    description: 'This approval was withdrawn. Any attendance change it made was reversed where possible.'
  }
};

export const FILTERS = [
  { key: 'all', label: 'All requests' },
  { key: 'pending', label: 'Pending' },
  { key: 'approved', label: 'Approved' },
  { key: 'rejected', label: 'Declined' }
];

export const TYPE_FILTERS = [
  { key: 'all', label: 'All types' },
  { key: LEAVE_PERMISSION, label: 'Leave permission' },
  { key: ABSENCE_EXPLANATION, label: 'Absence explanation' }
];

export function requestTypeOf(requestOrValue) {
  const value = typeof requestOrValue === 'string'
    ? requestOrValue
    : requestOrValue?.requestType || requestOrValue?.type;
  if (value === LEAVE_PERMISSION || value === 'leave') return LEAVE_PERMISSION;
  return ABSENCE_EXPLANATION;
}

export function requestTypeLabel(requestOrValue) {
  return typeMeta(requestTypeOf(requestOrValue)).label;
}

export function statusMeta(status) {
  return STATUS_META[status] || {
    key: status || 'unknown',
    label: String(status || 'Unknown').replace(/_/g, ' '),
    shortLabel: String(status || 'Unknown').replace(/_/g, ' '),
    tone: 'neutral',
    description: ''
  };
}

export function typeMeta(type) {
  const canonical = requestTypeOf(type);
  return TYPE_BY_VALUE[canonical] || TYPE_BY_VALUE[ABSENCE_EXPLANATION];
}

export function reasonCategoryMeta(value) {
  return REASON_CATEGORY_BY_VALUE[String(value || '')] || null;
}

export function reasonCategoryLabel(value) {
  return reasonCategoryMeta(value)?.label || '';
}

export function todayDateOnly(now = new Date()) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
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

export function calendarDays(from, to) {
  const start = parseDateOnly(from);
  const end = parseDateOnly(to || from);
  if (!start || !end || end < start) return null;
  return Math.floor((end - start) / 86400000) + 1;
}

export function formatDuration(days) {
  if (!Number.isFinite(days) || days < 1) return '';
  return days === 1 ? '1 calendar day' : `${days} calendar days`;
}

export function durationFor(request) {
  if (!request) return '';
  return formatDuration(calendarDays(request.fromDate, request.toDate || request.fromDate));
}

export function dateRangeLabel(request) {
  if (!request || !request.fromDate) return '';
  const to = request.toDate || request.fromDate;
  if (to === request.fromDate) return formatDate(request.fromDate);
  return `${formatDate(request.fromDate)} - ${formatDate(to)}`;
}

export function dateBoundsFor(type, today = todayDateOnly()) {
  return requestTypeOf(type) === LEAVE_PERMISSION
    ? { min: today, max: '' }
    : { min: '', max: today };
}

export function buildSummary(requests = []) {
  return requests.reduce((summary, request) => {
    summary.total += 1;
    if (request.status === 'pending' || request.status === 'pending_approval') summary.pending += 1;
    else if (request.status === 'approved') summary.approved += 1;
    else if (request.status === 'rejected') summary.declined += 1;
    else if (request.status === 'revoked') summary.revoked += 1;
    if (requestTypeOf(request) === LEAVE_PERMISSION) summary.leavePermissions += 1;
    else summary.explanations += 1;
    return summary;
  }, {
    total: 0,
    pending: 0,
    approved: 0,
    declined: 0,
    revoked: 0,
    leavePermissions: 0,
    explanations: 0
  });
}

export function filterCounts(requests = []) {
  const summary = buildSummary(requests);
  return {
    all: summary.total,
    pending: summary.pending,
    approved: summary.approved,
    rejected: summary.declined,
    leave_permission: summary.leavePermissions,
    absence_explanation: summary.explanations
  };
}

function searchText(request) {
  return [
    typeMeta(request).label,
    statusMeta(request.status).label,
    reasonCategoryLabel(request.reasonCategory),
    request.reason,
    request.fromDate,
    request.toDate,
    request.staffRemarks,
    request.rejectionReason,
    request.parentRemarks,
    request.approvedByName
  ].filter(Boolean).join(' ').toLowerCase();
}

function timeOf(value) {
  const time = value ? new Date(value).getTime() : 0;
  return Number.isNaN(time) ? 0 : time;
}

export function filterRequests(requests = [], {
  filter = 'all',
  type = 'all',
  query = '',
  sort = 'newest'
} = {}) {
  const term = String(query || '').trim().toLowerCase();
  const filtered = requests.filter((request) => {
    if (filter === 'pending' && request.status !== 'pending' && request.status !== 'pending_approval') return false;
    if (filter === 'approved' && request.status !== 'approved') return false;
    if (filter === 'rejected' && request.status !== 'rejected') return false;
    if (type !== 'all' && requestTypeOf(request) !== type) return false;
    if (term && !searchText(request).includes(term)) return false;
    return true;
  });

  const list = [...filtered];
  if (sort === 'oldest') {
    list.sort((a, b) => timeOf(a.createdAt) - timeOf(b.createdAt));
  } else if (sort === 'start-asc') {
    list.sort((a, b) => String(a.fromDate || '').localeCompare(String(b.fromDate || '')) || timeOf(b.createdAt) - timeOf(a.createdAt));
  } else if (sort === 'start-desc') {
    list.sort((a, b) => String(b.fromDate || '').localeCompare(String(a.fromDate || '')) || timeOf(b.createdAt) - timeOf(a.createdAt));
  } else {
    list.sort((a, b) => timeOf(b.createdAt) - timeOf(a.createdAt));
  }
  return list;
}

export function nextApprovedLeave(requests = [], today = todayDateOnly()) {
  return requests
    .filter((request) => (
      request.status === 'approved'
      && requestTypeOf(request) === LEAVE_PERMISSION
      && request.fromDate
      && (request.toDate || request.fromDate) >= today
    ))
    .sort((a, b) => String(a.fromDate).localeCompare(String(b.fromDate)))[0] || null;
}

export function statusDescription(request) {
  if (!request) return '';
  const parentDeclined = request.status === 'rejected'
    && request.parentApproved === false
    && !request.reviewedAt
    && !request.approvedAt;
  if (parentDeclined) return 'Your parent declined this request. No school decision was needed.';
  if (request.status === 'approved') {
    const category = reasonCategoryLabel(request.reasonCategory);
    if (requestTypeOf(request) === LEAVE_PERMISSION) {
      return 'Permission granted. Applicable school days are marked as permitted leave.';
    }
    return `Explanation accepted. Your attendance record remains an absence${category ? ` and is classified as ${category}` : ''}.`;
  }
  return statusMeta(request.status).description;
}

// Only show a note that actually exists. The label follows who wrote it, so a
// parent's response is never presented as a school reviewer's note.
export function noteFor(request) {
  if (!request) return null;
  const parentDeclined = request.status === 'rejected'
    && request.parentApproved === false
    && !request.reviewedAt
    && !request.approvedAt;
  if (request.staffRemarks || request.rejectionReason) {
    return {
      label: request.status === 'rejected' ? 'Reviewer note' : 'Latest update',
      text: request.staffRemarks || request.rejectionReason,
      tone: request.status === 'rejected' ? 'declined' : 'update'
    };
  }
  if (request.parentRemarks) {
    return {
      label: parentDeclined ? 'Parent note' : 'Parent response',
      text: request.parentRemarks,
      tone: parentDeclined ? 'declined' : 'update'
    };
  }
  return null;
}

export function attendanceOutcome(request) {
  if (!request || request.status !== 'approved') return null;
  const summary = request.attendanceSummary;
  const applied = Array.isArray(summary?.appliedDates) ? summary.appliedDates.length : 0;
  const conflicts = Array.isArray(summary?.conflicts) ? summary.conflicts.length : 0;
  const missing = Array.isArray(summary?.missing) ? summary.missing.length : 0;
  const weekends = Array.isArray(summary?.skippedDates?.weekends) ? summary.skippedDates.weekends.length : 0;
  const holidays = Array.isArray(summary?.skippedDates?.holidays) ? summary.skippedDates.holidays.length : 0;
  if (requestTypeOf(request) === LEAVE_PERMISSION) {
    return {
      tone: conflicts || missing ? 'warning' : 'success',
      label: 'Attendance updated',
      detail: [
        applied ? `${applied} school ${applied === 1 ? 'day' : 'days'} marked as permitted leave` : 'No applicable school days were marked',
        weekends ? `${weekends} weekend ${weekends === 1 ? 'day was' : 'days were'} skipped` : '',
        holidays ? `${holidays} holiday ${holidays === 1 ? 'day was' : 'days were'} skipped` : '',
        conflicts ? `${conflicts} existing ${conflicts === 1 ? 'record was' : 'records were'} preserved` : '',
        missing ? `${missing} ${missing === 1 ? 'day had' : 'days had'} no record` : ''
      ].filter(Boolean).join('. ') + '.'
    };
  }
  return {
    tone: conflicts || missing ? 'warning' : 'success',
    label: 'Attendance classified',
    detail: [
      applied ? `${applied} absence ${applied === 1 ? 'record was' : 'records were'} classified` : 'No absence record was classified',
      missing ? `${missing} ${missing === 1 ? 'day had' : 'days had'} no attendance record` : '',
      conflicts ? `${conflicts} non-absence ${conflicts === 1 ? 'record was' : 'records were'} preserved` : ''
    ].filter(Boolean).join('. ') + '. The day is still counted as an absence.'
  };
}

export function timelineFor(request) {
  if (!request) return [];
  const events = [];
  const leave = requestTypeOf(request) === LEAVE_PERMISSION;
  if (request.createdAt) {
    const waitingOnParentOnly = request.status === 'pending'
      || (request.status === 'rejected'
        && request.parentApproved === false
        && !request.reviewedAt
        && !request.approvedAt);
    events.push({
      key: 'submitted',
      label: leave ? 'Leave permission submitted' : 'Absence explanation submitted',
      at: request.createdAt,
      tone: 'info',
      detail: waitingOnParentOnly
        ? 'Your parent was asked to respond before school review.'
        : 'Your request entered the school review queue.'
    });
  }
  if (request.parentApprovedAt) {
    events.push({
      key: 'parent',
      label: request.parentApproved === false ? 'Parent declined' : 'Parent approved',
      at: request.parentApprovedAt,
      tone: request.parentApproved === false ? 'danger' : 'warning',
      detail: request.parentRemarks || 'Your parent recorded a response.'
    });
  }
  if (request.approvedAt || request.reviewedAt) {
    const approved = request.status === 'approved';
    events.push({
      key: 'decision',
      label: approved
        ? (leave ? 'Leave approved' : 'Explanation approved')
        : (leave ? 'Leave declined' : 'Explanation declined'),
      at: request.reviewedAt || request.approvedAt,
      tone: approved ? 'success' : 'danger',
      detail: request.approvedByName
        ? `Reviewed by ${request.approvedByName}.`
        : 'A school reviewer recorded the decision.'
    });
  }
  if (request.revokedAt) {
    events.push({
      key: 'revoked',
      label: 'Approval revoked',
      at: request.revokedAt,
      tone: 'neutral',
      detail: request.revokeReason || 'The approval was withdrawn.'
    });
  }
  return events;
}

export function validateDraft(draft, {
  maxReasonLength = MAX_REASON_LENGTH,
  maxRangeDays = MAX_RANGE_DAYS,
  maxFileMb = MAX_FILE_MB,
  today = todayDateOnly()
} = {}) {
  const errors = {};
  const type = requestTypeOf(draft.type);
  const from = parseDateOnly(draft.fromDate);
  const to = parseDateOnly(draft.toDate);
  if (!draft.fromDate) errors.fromDate = 'Choose a start date.';
  else if (!from) errors.fromDate = 'Enter a valid start date.';
  if (!draft.toDate) errors.toDate = 'Choose an end date.';
  else if (!to) errors.toDate = 'Enter a valid end date.';
  if (from && to) {
    if (to < from) errors.toDate = 'The end date cannot be before the start date.';
    else if (calendarDays(draft.fromDate, draft.toDate) > maxRangeDays) {
      errors.toDate = `A request can cover up to ${maxRangeDays} calendar days.`;
    } else if (type === ABSENCE_EXPLANATION && draft.toDate > today) {
      errors.toDate = 'An absence explanation can only cover dates that have already occurred.';
    } else if (type === LEAVE_PERMISSION && draft.fromDate < today) {
      errors.fromDate = 'Leave permission must start today or later.';
    }
  }

  if (!draft.reasonCategory) {
    errors.reasonCategory = 'Choose a reason category.';
  } else if (!reasonCategoryMeta(draft.reasonCategory)) {
    errors.reasonCategory = 'Choose a valid reason category.';
  }

  const reason = String(draft.reason || '').trim();
  if (!reason) errors.reason = 'Explain the reason for this request.';
  else if (reason.length > maxReasonLength) {
    errors.reason = `Keep the reason to ${maxReasonLength} characters or fewer.`;
  }

  if (draft.file) {
    const issue = fileError(draft.file, maxFileMb);
    if (issue) errors.file = issue;
    else if (type === ABSENCE_EXPLANATION && draft.reasonCategory !== 'sick_medical') {
      errors.file = 'A medical document can only be attached to a Sick / Medical explanation.';
    }
  }
  return { valid: Object.keys(errors).length === 0, errors };
}

export function isImageFile(file) {
  if (!file) return false;
  return /^image\//i.test(file.type || '') || /\.(jpe?g|png)$/i.test(file.name || '');
}

export function isPdfFile(fileOrName) {
  const name = typeof fileOrName === 'string' ? fileOrName : fileOrName?.name;
  return /\.pdf$/i.test(name || '') || fileOrName?.type === 'application/pdf';
}

export function fileError(file, maxMb = MAX_FILE_MB) {
  if (!file) return '';
  if (file.size > maxMb * 1024 * 1024) {
    return `That document is too large. Keep it under ${maxMb} MB.`;
  }
  const looksValid = /^(image\/(jpeg|png)|application\/pdf)$/i.test(file.type || '')
    || /\.(jpe?g|png|pdf)$/i.test(file.name || '');
  if (!looksValid) return 'Choose a PDF, JPG or PNG document.';
  return '';
}
