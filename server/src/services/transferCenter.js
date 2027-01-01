// Student transfer vocabulary and workflow helpers.
//
// Every route, export and report reads its status/reason definitions from here
// so the UI and the API can never disagree about what a transfer is doing.
// The rule the whole feature is built around: releasing a student is NOT
// completing a transfer. A student only moves when the receiving school accepts
// and the enrollment update succeeds.
const { Sequence } = require('../models');

// The statuses a transfer can be in.
//   pending        – a registrar queued it; the source director must release
//   released       – the source released the student; the receiver must decide
//   info_requested – the receiver asked for more information from the source
//   approved       – the receiver accepted AND the student's records moved
//   rejected       – the source director refused to release
//   declined       – the receiving school refused the student
//   cancelled      – the source withdrew the request before a decision
//   failed         – acceptance was attempted but the enrollment update failed
const TRANSFER_STATUSES = [
  'pending', 'released', 'info_requested', 'approved',
  'rejected', 'declined', 'cancelled', 'failed'
];

// Statuses that still represent a live claim on the student. Nothing else may
// be created for that student until the claim is resolved.
const ACTIVE_STATUSES = ['pending', 'released', 'info_requested', 'failed'];

const STATUS_LABELS = {
  pending: 'Awaiting Director Release',
  released: 'Awaiting Receiving School',
  info_requested: 'Information Requested',
  approved: 'Completed',
  rejected: 'Rejected by Origin',
  declined: 'Declined by Receiver',
  cancelled: 'Cancelled',
  failed: 'Processing Failed'
};

// Human labels are stored on the record as `reason`; the code drives reports.
const TRANSFER_REASONS = [
  { value: 'family-relocation', label: 'Family relocation' },
  { value: 'change-of-residence', label: 'Change of residence' },
  { value: 'parent-request', label: 'Parent or guardian request' },
  { value: 'school-change', label: 'School change' },
  { value: 'administrative', label: 'Administrative decision' },
  { value: 'other', label: 'Other' }
];

const REASON_LABELS = Object.fromEntries(TRANSFER_REASONS.map((r) => [r.value, r.label]));

function reasonLabel(code, fallback = '') {
  return REASON_LABELS[code] || fallback || '';
}

// Match a legacy free-text reason to a policy code so old records still group
// correctly in reports.
function inferReasonCode(text) {
  const value = String(text || '').trim().toLowerCase();
  if (!value) return '';
  const hit = TRANSFER_REASONS.find((r) => r.label.toLowerCase() === value);
  if (hit) return hit.value;
  if (/relocat/.test(value)) return 'family-relocation';
  if (/residen|address|move/.test(value)) return 'change-of-residence';
  if (/parent|guardian|family request/.test(value)) return 'parent-request';
  if (/school change|transfer to/.test(value)) return 'school-change';
  if (/administrat|policy|decision/.test(value)) return 'administrative';
  return 'other';
}

function displayName(student) {
  if (!student) return '';
  return `${student.firstName || ''} ${student.lastName || ''}`.trim();
}

function actor(req) {
  const session = req.session || {};
  return {
    id: String(session.admin_id || ''),
    name: String(session.full_name || session.username || session.admin_id || ''),
    role: String(session.liveRole || session.role || ''),
    schoolId: session.school_id || null
  };
}

// Atomically reserve the next reference for this calendar year. The sparse
// unique index on `reference` is the final guard, and the caller retries on a
// duplicate-key error if a manually inserted reference ever collides.
async function nextReference(year = new Date().getFullYear()) {
  const counter = await Sequence.findOneAndUpdate(
    { _id: `transfer-${year}` },
    { $inc: { seq: 1 } },
    { upsert: true, returnDocument: 'after' }
  );
  return `TRF-${year}-${String(counter.seq).padStart(5, '0')}`;
}

// Append an event to the transfer's immutable history. The caller saves the
// document; this helper never writes on its own.
function pushEvent(transfer, event) {
  if (!transfer || !event || !event.type) return;
  transfer.events.push({
    type: event.type,
    at: event.at || new Date(),
    byId: event.byId || '',
    byName: event.byName || '',
    byRole: event.byRole || '',
    schoolId: event.schoolId || null,
    schoolName: event.schoolName || '',
    note: event.note || '',
    fromStatus: event.fromStatus || '',
    toStatus: event.toStatus || ''
  });
  if (transfer.events.length > 100) transfer.events.splice(0, transfer.events.length - 100);
}

// Flatten the stored events for the detail drawer. Legacy rows created before
// events existed are reconstructed from their timestamps so the history is
// still honest about what the record proves (and says nothing it does not).
function buildTimeline(transfer) {
  const events = Array.isArray(transfer.events) ? transfer.events : [];
  const timeline = events.map((e) => ({
    type: e.type,
    at: e.at,
    byId: e.byId || '',
    byName: e.byName || '',
    byRole: e.byRole || '',
    schoolId: e.schoolId || null,
    schoolName: e.schoolName || '',
    note: e.note || '',
    fromStatus: e.fromStatus || '',
    toStatus: e.toStatus || ''
  }));

  if (!timeline.length) {
    const push = (type, at, extra = {}) => {
      if (!at) return;
      timeline.push({ type, at, byId: '', byName: '', byRole: '', schoolId: null, schoolName: '', note: '', fromStatus: '', toStatus: '', ...extra });
    };
    push('created', transfer.createdAt, {
      byName: transfer.requestedByName || '',
      note: 'Request recorded',
      toStatus: 'pending'
    });
    if (transfer.decidedAt) {
      push(transfer.status === 'rejected' ? 'rejected' : 'released', transfer.decidedAt, {
        byName: transfer.decidedByName || '',
        note: transfer.decisionNotes || '',
        toStatus: transfer.status === 'rejected' ? 'rejected' : 'released'
      });
    }
    if (transfer.cancelledAt) {
      push('cancelled', transfer.cancelledAt, {
        byName: transfer.cancelledByName || '',
        note: transfer.cancelReason || '',
        toStatus: 'cancelled'
      });
    }
    if (transfer.acceptedAt && ['approved', 'declined', 'failed'].includes(transfer.status)) {
      const acceptedType = transfer.status === 'declined'
        ? 'declined'
        : transfer.status === 'approved' ? 'completed' : 'failed';
      push(acceptedType, transfer.acceptedAt, {
        byName: transfer.acceptedByName || '',
        note: acceptedType === 'failed'
          ? (transfer.processingError || 'Acceptance was attempted, but completion is not recorded.')
          : transfer.acceptNotes || '',
        toStatus: transfer.status
      });
    }
  }

  return timeline.sort((a, b) => new Date(a.at) - new Date(b.at));
}

// Why can (or can't) this student be transferred right now? The UI shows this
// reason instead of silently hiding ineligible students.
function eligibilityOf(student, activeTransfer) {
  if (!student) {
    return { eligible: false, code: 'not_found', reason: 'Student not found in this school.' };
  }
  if (student.status !== 'active') {
    const label = student.status === 'graduated'
      ? 'graduated'
      : student.status === 'transferred'
        ? 'already transferred'
        : student.status === 'withdrawn'
          ? 'withdrawn'
          : student.status === 'suspended'
            ? 'suspended'
            : 'not actively enrolled';
    return { eligible: false, code: 'status', reason: `This student is ${label}. Only actively enrolled students can be transferred.` };
  }
  if (student.isSuspended) {
    return { eligible: false, code: 'suspended', reason: 'This student’s access is suspended. Restore the student before transferring.' };
  }
  if (activeTransfer) {
    return {
      eligible: false,
      code: 'existing_transfer',
      reason: `An active transfer already exists (${activeTransfer.reference || 'reference pending'} — ${STATUS_LABELS[activeTransfer.status] || activeTransfer.status}).`,
      transferId: String(activeTransfer._id),
      transferReference: activeTransfer.reference || '',
      transferStatus: activeTransfer.status
    };
  }
  return { eligible: true, code: 'ok', reason: '' };
}

// Every status that needs the receiving school to do something.
function statusNeedsReceiver(status) {
  return status === 'released' || status === 'info_requested' || status === 'failed';
}

module.exports = {
  TRANSFER_STATUSES,
  ACTIVE_STATUSES,
  STATUS_LABELS,
  TRANSFER_REASONS,
  REASON_LABELS,
  reasonLabel,
  inferReasonCode,
  displayName,
  actor,
  nextReference,
  pushEvent,
  buildTimeline,
  eligibilityOf,
  statusNeedsReceiver
};
