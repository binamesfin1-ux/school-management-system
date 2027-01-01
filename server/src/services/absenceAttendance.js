// Attendance reconciliation for the student absence/leave workflow.
//
// Two decisions deliberately produce different attendance facts:
//   * an approved leave permission marks applicable school days as
//     `granted_leave` (the student was permitted to be away);
//   * an approved absence explanation leaves the day `absent` and records the
//     approved reason beside it.
//
// The helpers below never overwrite a Present (or Late/Excused) record without
// flagging the conflict. Every automatic change appends to `statusHistory`, so
// an approved leave can be revoked without losing what the register originally
// said.

const { Attendance, SchoolEvent } = require('../models');

const REASON_CATEGORIES = [
  {
    value: 'sick_medical',
    label: 'Sick / Medical',
    classification: 'sick',
    description: 'Illness, medical appointment or hospital care.'
  },
  {
    value: 'family_emergency',
    label: 'Family Emergency',
    classification: 'family_emergency',
    description: 'An urgent family situation that needed you at home.'
  },
  {
    value: 'personal_reasons',
    label: 'Personal Reasons',
    classification: 'personal',
    description: 'A personal matter that could not be scheduled outside school.'
  },
  {
    value: 'family_reasons',
    label: 'Family Reasons',
    classification: 'family_reason',
    description: 'A planned family commitment or responsibility.'
  },
  {
    value: 'bereavement',
    label: 'Bereavement',
    classification: 'bereavement',
    description: 'The death of a family member or someone close to you.'
  },
  {
    value: 'other',
    label: 'Other',
    classification: 'other_excused',
    description: 'A reason that does not fit the other categories.'
  }
];

const REASON_CATEGORY_MAP = Object.fromEntries(
  REASON_CATEGORIES.map((category) => [category.value, category])
);

function reasonCategoryMeta(value) {
  return REASON_CATEGORY_MAP[String(value || '')] || null;
}

function requestTypeOf(row) {
  if (!row) return '';
  if (row.requestType) return row.requestType;
  if (!row.studentId) return 'staff_leave';
  if (row.type === 'leave') return 'leave_permission';
  return 'absence_explanation';
}

function isSchoolDay(dateString) {
  const date = new Date(`${dateString}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return false;
  const day = date.getUTCDay();
  return day !== 0 && day !== 6;
}

function uniqueDates(dates) {
  return [...new Set((dates || []).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(String(date))))].sort();
}

async function applicableSchoolDays(schoolId, dates) {
  const all = uniqueDates(dates);
  const weekdays = all.filter(isSchoolDay);
  const weekends = all.filter((date) => !isSchoolDay(date));
  let holidays = [];
  if (weekdays.length) {
    // Only published events can close the school, and a multi-day holiday
    // closes every school day it spans, not just its first date.
    const rows = await SchoolEvent.find({
      schoolId,
      status: 'published',
      category: { $regex: /holiday/i },
      date: { $lte: weekdays[weekdays.length - 1] },
      endDate: { $gte: weekdays[0] }
    }).select('date endDate').lean();
    const wanted = new Set(weekdays);
    const holidaySet = new Set();
    const dayMs = 24 * 60 * 60 * 1000;
    for (const row of rows) {
      const startParts = String(row.date || '').split('-').map(Number);
      const endParts = String(row.endDate || row.date || '').split('-').map(Number);
      if (startParts.length !== 3 || endParts.length !== 3) continue;
      let cursor = new Date(startParts[0], startParts[1] - 1, startParts[2]);
      const end = new Date(endParts[0], endParts[1] - 1, endParts[2]);
      while (cursor <= end) {
        const stamp = `${cursor.getFullYear()}-${String(cursor.getMonth() + 1).padStart(2, '0')}-${String(cursor.getDate()).padStart(2, '0')}`;
        if (wanted.has(stamp)) holidaySet.add(stamp);
        cursor = new Date(cursor.getTime() + dayMs);
      }
    }
    holidays = weekdays.filter((date) => holidaySet.has(date));
  }
  const holidaySet = new Set(holidays);
  return {
    schoolDays: weekdays.filter((date) => !holidaySet.has(date)),
    weekends,
    holidays
  };
}

function historyEntry(action, previousStatus, status, actorType, actorId, reason = '') {
  return {
    status,
    previousStatus: previousStatus || '',
    action,
    reason: String(reason || '').slice(0, 500),
    changedByType: actorType || 'system',
    changedById: String(actorId || ''),
    changedAt: new Date()
  };
}

// Apply an approved leave permission to every applicable school day. Existing
// Present/Late/Excused rows are preserved and reported as conflicts; an existing
// Absent row is corrected to granted_leave with an audit entry.
async function applyApprovedLeave({ schoolId, studentId, request, actorType, actorId }) {
  const dates = uniqueDates(request.dates || []);
  const { schoolDays, weekends, holidays } = await applicableSchoolDays(schoolId, dates);
  const requestId = String(request._id);
  const appliedDates = [];
  const conflicts = [];
  const leaveReason = `Approved leave: ${String(request.reason || '').slice(0, 300)}`.trim();

  for (const date of schoolDays) {
    const existing = await Attendance.findOne({ schoolId, studentId, date });

    if (!existing) {
      try {
        await Attendance.findOneAndUpdate(
          { schoolId, studentId, date },
          {
            $setOnInsert: { schoolId, studentId, date, createdAt: new Date() },
            $set: {
              status: 'granted_leave',
              reason: leaveReason,
              leaveRequestId: requestId,
              recordedByType: actorType || 'system',
              recordedById: String(actorId || ''),
              updatedAt: new Date()
            },
            $push: {
              statusHistory: historyEntry(
                'leave_approved', '', 'granted_leave', actorType, actorId, leaveReason
              )
            }
          },
          { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
        );
        appliedDates.push(date);
      } catch (err) {
        // A concurrent write created the row between our read and upsert. Keep
        // the existing record and let a reviewer see the conflict.
        if (err && err.code === 11000) {
          conflicts.push({ date, previousStatus: 'concurrent_write', action: 'preserved_concurrent_record' });
        } else {
          throw err;
        }
      }
      continue;
    }

    if (['present', 'late', 'excused', 'approved_absence'].includes(existing.status)) {
      conflicts.push({
        date,
        previousStatus: existing.status,
        action: 'preserved_existing',
        message: `The register already recorded ${existing.status}; it was not overwritten.`
      });
      continue;
    }

    if (existing.status === 'granted_leave') {
      if (existing.leaveRequestId && existing.leaveRequestId !== requestId) {
        conflicts.push({
          date,
          previousStatus: 'granted_leave',
          action: 'already_on_leave',
          message: 'Another approved leave already covers this day.'
        });
      } else {
        await Attendance.updateOne(
          { _id: existing._id },
          { $set: { leaveRequestId: requestId, updatedAt: new Date() } }
        );
        appliedDates.push(date);
      }
      continue;
    }

    if (existing.status === 'absent') {
      const updated = await Attendance.findOneAndUpdate(
        { _id: existing._id, status: 'absent' },
        {
          $set: {
            status: 'granted_leave',
            reason: existing.reason || leaveReason,
            leaveRequestId: requestId,
            recordedByType: actorType || 'system',
            recordedById: String(actorId || ''),
            updatedAt: new Date()
          },
          $push: {
            statusHistory: historyEntry(
              'leave_approved', 'absent', 'granted_leave', actorType, actorId, leaveReason
            )
          }
        },
        { returnDocument: 'after' }
      );
      if (updated) appliedDates.push(date);
      else conflicts.push({ date, previousStatus: 'absent', action: 'concurrent_update' });
      continue;
    }

    conflicts.push({
      date,
      previousStatus: existing.status || 'unknown',
      action: 'preserved_unknown_status'
    });
  }

  return {
    requestType: 'leave_permission',
    appliedDates,
    skippedDates: { weekends, holidays },
    conflicts,
    missing: []
  };
}

// Apply an approved absence explanation. The status stays `absent`; only the
// classification fields change. No attendance row is invented for a day the
// register never recorded.
async function applyApprovedExplanation({ schoolId, studentId, request, actorType, actorId }) {
  const dates = uniqueDates(request.dates || []);
  const requestId = String(request._id);
  const meta = reasonCategoryMeta(request.reasonCategory) || reasonCategoryMeta('other');
  const appliedDates = [];
  const conflicts = [];
  const missing = [];

  for (const date of dates) {
    const existing = await Attendance.findOne({ schoolId, studentId, date });
    if (!existing) {
      missing.push({
        date,
        action: 'no_attendance_record',
        message: 'No attendance was recorded for this day, so there was nothing to classify.'
      });
      continue;
    }

    if (existing.status !== 'absent') {
      conflicts.push({
        date,
        previousStatus: existing.status,
        action: 'preserved_non_absent',
        message: `The register recorded ${existing.status}; an explanation does not change that fact.`
      });
      continue;
    }

    if (
      existing.absenceRequestId
      && existing.absenceRequestId !== requestId
      && existing.absenceExplanationStatus === 'approved'
    ) {
      conflicts.push({
        date,
        previousStatus: existing.status,
        action: 'already_explained',
        message: 'Another approved explanation already classifies this absence.'
      });
      continue;
    }

    const updated = await Attendance.findOneAndUpdate(
      { _id: existing._id, status: 'absent' },
      {
        $set: {
          absenceReasonCategory: meta.value,
          absenceReasonCode: meta.value,
          absenceReasonLabel: meta.label,
          attendanceClassification: meta.classification,
          absenceExplanationStatus: 'approved',
          absenceRequestId: requestId,
          absenceExplanationReviewedAt: new Date(),
          updatedAt: new Date()
        },
        $push: {
          statusHistory: historyEntry(
            'explanation_approved',
            existing.status,
            'absent',
            actorType,
            actorId,
            `Approved ${meta.label} explanation`
          )
        }
      },
      { returnDocument: 'after' }
    );

    if (updated) appliedDates.push(date);
    else conflicts.push({ date, previousStatus: 'absent', action: 'concurrent_update' });
  }

  return {
    requestType: 'absence_explanation',
    appliedDates,
    skippedDates: { weekends: [], holidays: [] },
    conflicts,
    missing,
    classification: meta.classification,
    reasonCategory: meta.value
  };
}

// Undo the attendance side of an approved request. Used when an authorised
// reviewer revokes an approval. The helper is intentionally conservative: if a
// later change has touched the record, it is preserved and flagged instead of
// being silently overwritten.
async function revokeAttendance({ schoolId, studentId, request, actorType, actorId, reason = '' }) {
  const type = requestTypeOf(request);
  const requestId = String(request._id);
  const restored = [];
  const conflicts = [];

  if (type === 'leave_permission') {
    const rows = await Attendance.find({ schoolId, studentId, leaveRequestId: requestId });
    for (const row of rows) {
      const history = Array.isArray(row.statusHistory) ? row.statusHistory : [];
      const approval = [...history].reverse().find((entry) => entry.action === 'leave_approved');
      const latest = history[history.length - 1];
      if (!approval || !latest || latest.action !== 'leave_approved') {
        conflicts.push({
          date: row.date,
          previousStatus: row.status,
          action: 'preserved_later_change',
          message: 'A later attendance change was preserved.'
        });
        continue;
      }
      if (approval.previousStatus) {
        await Attendance.updateOne(
          { _id: row._id, status: row.status },
          {
            $set: {
              status: approval.previousStatus,
              leaveRequestId: '',
              updatedAt: new Date()
            },
            $push: {
              statusHistory: historyEntry(
                'leave_revoked',
                row.status,
                approval.previousStatus,
                actorType,
                actorId,
                reason
              )
            }
          }
        );
        restored.push({ date: row.date, status: approval.previousStatus });
      } else {
        // The approval created this row. Removing it restores the absence of a
        // record; the request's audit trail and the global audit log retain the
        // history of why it existed.
        await Attendance.deleteOne({ _id: row._id, leaveRequestId: requestId });
        restored.push({ date: row.date, status: 'unrecorded' });
      }
    }
    return { requestType: type, restored, conflicts };
  }

  if (type === 'absence_explanation') {
    const rows = await Attendance.find({ schoolId, studentId, absenceRequestId: requestId });
    for (const row of rows) {
      const history = Array.isArray(row.statusHistory) ? row.statusHistory : [];
      const approval = [...history].reverse().find((entry) => entry.action === 'explanation_approved');
      const latest = history[history.length - 1];
      if (!approval || !latest || latest.action !== 'explanation_approved') {
        conflicts.push({
          date: row.date,
          previousStatus: row.status,
          action: 'preserved_later_change',
          message: 'A later attendance change was preserved.'
        });
        continue;
      }
      await Attendance.updateOne(
        { _id: row._id, status: 'absent' },
        {
          $set: {
            absenceReasonCategory: '',
            absenceReasonCode: '',
            absenceReasonLabel: '',
            attendanceClassification: '',
            absenceExplanationStatus: '',
            absenceRequestId: '',
            absenceExplanationReviewedAt: null,
            updatedAt: new Date()
          },
          $push: {
            statusHistory: historyEntry(
              'explanation_revoked', row.status, 'absent', actorType, actorId, reason
            )
          }
        }
      );
      restored.push({ date: row.date, status: 'absent' });
    }
    return { requestType: type, restored, conflicts };
  }

  return { requestType: type, restored, conflicts };
}

module.exports = {
  REASON_CATEGORIES,
  REASON_CATEGORY_MAP,
  reasonCategoryMeta,
  requestTypeOf,
  applicableSchoolDays,
  applyApprovedLeave,
  applyApprovedExplanation,
  revokeAttendance
};
