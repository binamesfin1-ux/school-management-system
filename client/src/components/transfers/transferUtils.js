// Shared vocabulary for the transfer UI. The server owns the actual status
// values and reason list; this file only maps them to presentation. Keeping the
// labels here means a badge, the drawer and the register never disagree.

export const STATUS_META = {
  pending: {
    label: 'Awaiting Director Release',
    short: 'Director review',
    tone: 'amber',
    icon: 'clock',
    description: 'The registrar submitted this request. The source director must release or reject it.'
  },
  released: {
    label: 'Awaiting Receiving School',
    short: 'Receiver decision',
    tone: 'blue',
    icon: 'send',
    description: 'The student was released by the origin school. The receiving school has not decided yet.'
  },
  info_requested: {
    label: 'Information Requested',
    short: 'More information',
    tone: 'violet',
    icon: 'helpCircle',
    description: 'The receiving school asked for more information. Nothing has moved.'
  },
  approved: {
    label: 'Completed',
    short: 'Completed',
    tone: 'green',
    icon: 'checkCircle',
    description: 'The receiving school accepted and the enrollment update succeeded.'
  },
  rejected: {
    label: 'Rejected by Origin',
    short: 'Rejected',
    tone: 'red',
    icon: 'x',
    description: 'The source director rejected the request. The student stayed enrolled.'
  },
  declined: {
    label: 'Declined by Receiver',
    short: 'Declined',
    tone: 'red',
    icon: 'x',
    description: 'The receiving school declined the transfer. The student stayed enrolled at the origin.'
  },
  cancelled: {
    label: 'Cancelled',
    short: 'Cancelled',
    tone: 'slate',
    icon: 'x',
    description: 'The sending school withdrew the request. The record and its history are kept.'
  },
  failed: {
    label: 'Processing Failed',
    short: 'Processing failed',
    tone: 'danger',
    icon: 'alertTriangle',
    description: 'The receiving school attempted acceptance, but the enrollment update was not marked complete. A retry can finish any remaining steps safely.'
  }
};

export const STATUS_ORDER = [
  'pending', 'released', 'info_requested', 'approved', 'failed', 'declined', 'rejected', 'cancelled'
];

// Fallback only. The page and the form prefer the server-owned list returned by
// /transfer/all?meta=1 so policy changes never require a frontend release.
export const DEFAULT_REASONS = [
  { value: 'family-relocation', label: 'Family relocation' },
  { value: 'change-of-residence', label: 'Change of residence' },
  { value: 'parent-request', label: 'Parent or guardian request' },
  { value: 'school-change', label: 'School change' },
  { value: 'administrative', label: 'Administrative decision' },
  { value: 'other', label: 'Other' }
];

export const WORKFLOW_STAGES = [
  {
    key: 'created',
    label: 'Request Created',
    hint: 'A registrar or director records the transfer.'
  },
  {
    key: 'origin-review',
    label: 'Origin School Review',
    hint: 'The source director reviews and releases, or rejects.'
  },
  {
    key: 'released',
    label: 'Student Released',
    hint: 'The origin lets the student go; the student stays enrolled until acceptance.'
  },
  {
    key: 'receiver',
    label: 'Receiving School Decision',
    hint: 'The receiving registrar accepts, declines, or asks for information.'
  },
  {
    key: 'completed',
    label: 'Transfer Completed',
    hint: 'Acceptance succeeded and the receiving enrollment was updated.'
  }
];

export function statusMeta(status) {
  return STATUS_META[status] || {
    label: status ? String(status) : 'Unknown',
    short: status ? String(status) : 'Unknown',
    tone: 'slate',
    icon: 'info',
    description: ''
  };
}

// How far along the five-stage lifecycle a status has travelled. `reached` is
// the stage the transfer is currently at; everything before it is done.
export function reachedStage(status, transfer) {
  if (status === 'cancelled' && transfer?.events?.some((event) => event.type === 'released')) {
    return 3;
  }
  switch (status) {
    case 'pending': return 1;
    case 'released':
    case 'info_requested':
    case 'failed': return 3;
    case 'approved': return 4;
    case 'rejected': return 1;
    case 'declined': return 3;
    case 'cancelled': return 1;
    default: return 0;
  }
}

export function stageState(status, index, transfer) {
  const meta = statusMeta(status);
  const reached = reachedStage(status, transfer);
  if (status === 'approved') return index <= 4 ? 'done' : 'todo';
  if (index < reached) return 'done';
  if (index > reached) return 'todo';
  if (status === 'rejected' || status === 'declined' || status === 'failed') return 'error';
  if (status === 'cancelled') return 'stopped';
  return meta.tone === 'green' ? 'done' : 'current';
}

export function directionOf(transfer, schoolId) {
  if (!transfer) return 'outgoing';
  return String(transfer.sourceSchoolId) === String(schoolId) ? 'outgoing' : 'incoming';
}

export function otherSchoolName(transfer, schoolId, schools) {
  if (!transfer) return '—';
  const outgoing = directionOf(transfer, schoolId) === 'outgoing';
  const id = outgoing ? transfer.destinationSchoolId : transfer.sourceSchoolId;
  const stored = outgoing ? transfer.destinationSchoolName : transfer.sourceSchoolName;
  const hit = (schools || []).find((s) => String(s._id) === String(id));
  return hit?.name || stored || '—';
}

export function formatDate(value, fallback = '—') {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

export function formatDateTime(value, fallback = '—') {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  return date.toLocaleString('en-GB', {
    day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

export function relativeTime(value, fallback = '—') {
  if (!value) return fallback;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return fallback;
  const diff = Date.now() - date.getTime();
  const minutes = Math.round(diff / 60000);
  if (Math.abs(minutes) < 1) return 'just now';
  if (Math.abs(minutes) < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return `${hours} hr ago`;
  const days = Math.round(hours / 24);
  if (Math.abs(days) < 30) return `${days} day${Math.abs(days) === 1 ? '' : 's'} ago`;
  return formatDate(value);
}

function localISODate(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

export function tomorrowISO() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return localISODate(date);
}

export function todayISO() {
  return localISODate(new Date());
}

export function initialsOf(name = '') {
  const parts = String(name).trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return `${parts[0][0] || ''}${parts.length > 1 ? parts[parts.length - 1][0] || '' : ''}`.toUpperCase();
}

export function placementOf(source) {
  if (!source) return '—';
  const grade = source.grade != null ? `Grade ${source.grade}` : '';
  const section = source.section ? `Section ${source.section}` : '';
  const base = [grade, section].filter(Boolean).join(', ');
  return base || '—';
}

export function fileSize(bytes) {
  const size = Number(bytes) || 0;
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / (1024 * 1024)).toFixed(1)} MB`;
}

// A single place to explain what the caller can do next. Used by the register,
// the drawer and the overview card hint.
export function nextActionText(transfer, { isDirector, isRegistrar, schoolId }) {
  if (!transfer) return '';
  if (transfer.processing) return 'Enrollment update in progress. Wait for it to finish before taking another action.';
  const outgoing = directionOf(transfer, schoolId) === 'outgoing';
  switch (transfer.status) {
    case 'pending':
      if (!outgoing) return 'The origin school has not released the student yet.';
      return isDirector ? 'Release or reject this request.' : 'Awaiting the director’s release decision.';
    case 'released':
      if (outgoing) return 'Awaiting the receiving school’s decision. The student has not moved.';
      return isRegistrar ? 'Review and accept or decline the incoming student.' : 'Awaiting the receiving registrar.';
    case 'info_requested':
      if (outgoing) return 'Provide the information the receiving school requested.';
      return 'Awaiting information from the sending school.';
    case 'failed':
      return outgoing
        ? 'The receiving school must review the current record and retry the enrollment update.'
        : isRegistrar ? 'Resolve the cause, then retry the enrollment update.' : 'The receiving registrar must retry.';
    case 'approved':
      return 'Completed. The receiving enrollment was updated.';
    case 'rejected':
      return 'Closed. The source director rejected the request.';
    case 'declined':
      return 'Closed. The receiving school declined; the student stayed at the origin.';
    case 'cancelled':
      return 'Closed. The sending school withdrew the request.';
    default:
      return '';
  }
}

export function reasonText(transfer) {
  if (!transfer) return '—';
  if (transfer.reasonDetail) return `${transfer.reason || 'Other'} — ${transfer.reasonDetail}`;
  return transfer.reason || '—';
}
