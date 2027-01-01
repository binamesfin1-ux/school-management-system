// Cross-school student transfer.
//
// Lifecycle (one workflow, two entry points):
//   registrar -> pending -> director releases -> released -> receiver decides
//   director  -> submitted and released at once -> released -> receiver decides
//   released  -> approved only after the receiving school accepts AND the
//                enrollment update succeeds
//   released  -> info_requested -> released (when the receiver asks a question)
//   released  -> failed (acceptance attempted, enrollment update failed) -> retry
//   pending/released/info_requested -> cancelled (recorded, never deleted)
//
// What moves and what stays: records that belong to the student personally
// (profile, cards, attendance, conduct, leave requests, meals, planner, family
// correspondence, reports, student uploads, authored quizzes) move with them.
// Records that only make sense inside the source school's curriculum or
// community - marks, assignment submissions, exam sessions, discussion posts,
// polls, ratings, chat rooms - stay behind as that school's archive.
const express = require('express');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const router = express.Router();
const {
  School, Student, Parent, TransferRequest,
  StudentCard, Attendance, BehaviorEvent, StudentWarning, AbsenceRequest,
  MealRecord, StudyPlan, Notification, FamilyMessage,
  FamilyReport, Report, LearningResource, PracticeQuiz,
  Room, RoomParticipant
} = require('../models');
const { requireAdmin, isDirector, isRegistrar } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { notifyAdminRoles } = require('../ws');
const { generateStudentId } = require('../utils/accountIds');
const { makeUploader } = require('../utils/upload');
const { DOC_MB } = require('../utils/uploadLimits');
const {
  ACTIVE_STATUSES, STATUS_LABELS, TRANSFER_REASONS, TRANSFER_STATUSES,
  reasonLabel, inferReasonCode, displayName, actor, nextReference,
  pushEvent, buildTimeline, eligibilityOf
} = require('../services/transferCenter');

// Collections keyed by the student's string id. One bulk update each.
const STRING_STUDENTID_COLLECTIONS = [
  StudentCard, Attendance, BehaviorEvent, StudentWarning, AbsenceRequest,
  MealRecord, StudyPlan, FamilyMessage, FamilyReport, PracticeQuiz
];
// The same set plus the three collections whose student key has another name —
// used only when a studentId clash at the destination forces a re-key.
const REKEY_COLLECTIONS = [
  ...STRING_STUDENTID_COLLECTIONS.map((m) => [m, 'studentId']),
  [Notification, 'targetStudent'],
  [Report, 'targetId'],
  [LearningResource, 'uploadedById']
];

// Supporting documents. The folder is private: files are only streamed through
// the authorization-checked download route below.
const TRANSFER_DOC_UPLOAD = makeUploader(
  'transfers',
  ['.pdf', '.jpg', '.jpeg', '.png', '.webp', '.doc', '.docx'],
  DOC_MB
).upload.single('file');
// Transfer documents are stored privately. Never let a raw route response leak
// their disk path; clients receive a dedicated, authorization-checked download
// URL from the detail endpoint instead.
function transferForClient(value) {
  const data = value && typeof value.toObject === 'function' ? value.toObject() : value;
  if (!data) return data;
  return {
    ...data,
    documents: (Array.isArray(data.documents) ? data.documents : []).map((doc) => {
      const { filePath: _privatePath, ...rest } = doc;
      return rest;
    })
  };
}

const TRANSFER_DOC_CATEGORIES = new Set(['transfer-letter', 'supporting', 'other']);
const DOCS_ROOT = path.resolve(__dirname, '..', '..', 'uploads', 'transfers');
// An acceptance moves records across many collections. If the process dies
// mid-flight the lock must not strand the transfer forever, but it also must
// not be cleared while a normal request is still working. Fifteen minutes is
// far longer than a healthy move takes, so a stale lock can be reclaimed.
const PROCESSING_STALE_MS = 15 * 60 * 1000;

function processingIsStale(transfer) {
  if (!transfer.processing) return false;
  const started = transfer.processingStartedAt ? new Date(transfer.processingStartedAt).getTime() : 0;
  return !started || Date.now() - started > PROCESSING_STALE_MS;
}

function reclaimOrFreeProcessing() {
  return {
    $or: [
      { processing: { $ne: true } },
      { processing: true, processingStartedAt: null },
      { processingStartedAt: { $lt: new Date(Date.now() - PROCESSING_STALE_MS) } }
    ]
  };
}

function acceptanceHasStarted(transfer) {
  return transfer.processing === true || Boolean(transfer.acceptedAt);
}

function discardUploadedFile(file) {
  if (!file || !file.path) return;
  try { fs.unlinkSync(file.path); } catch { /* upload may already be gone */ }
}

function canManageTransfers(req) {
  return isRegistrar(req.session) || isDirector(req.session);
}

function roleOf(req) {
  return String(req.session.liveRole || req.session.role || '');
}

function manageDenied(res) {
  return res.status(403).json({ error: 'Only the registrar or the director can manage transfers.' });
}

// Which side of this transfer is the caller's school? null means neither.
function sideOf(req, transfer) {
  const schoolId = String(req.session.school_id || '');
  if (String(transfer.sourceSchoolId) === schoolId) return 'source';
  if (String(transfer.destinationSchoolId) === schoolId) return 'destination';
  return null;
}

function transferLink(role, id) {
  const base = role === 'registrar' ? '/registrar/transfers' : '/admin/transfers';
  return `${base}?transfer=${encodeURIComponent(String(id))}`;
}

async function notifyRoles(schoolId, roles, { title, content, id }) {
  for (const role of roles) {
    await notifyAdminRoles(schoolId, [role], { type: 'transfer_update' }, {
      title,
      content,
      link: transferLink(role, id)
    });
  }
}

function todayStart() {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
}

function parseDateOnly(value) {
  if (value === undefined || value === null || value === '') return {};
  const text = String(value).trim();
  // Accept YYYY-MM-DD or an ISO timestamp; reject impossible dates rather than
  // letting Date roll them over (2026-02-31 -> March).
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    const date = new Date(Number(y), Number(m) - 1, Number(d));
    if (date.getFullYear() !== Number(y) || date.getMonth() !== Number(m) - 1 || date.getDate() !== Number(d)) {
      return { error: 'Effective date is not a valid calendar date.' };
    }
    return { date };
  }
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return { error: 'Effective date is not valid.' };
  return { date };
}

function escapeRegex(value) {
  return String(value || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Data move. Runs inside the acceptance/retry handlers; throws on any condition
// that should leave the request undecided (destination gone, student no longer
// active, and so on). Individual updateMany calls are idempotent, so a retry
// after a partial failure finishes the remainder rather than starting over. If
// the student is already at the destination, the move is treated as done so a
// retry after a late failure can complete cleanly.
// ---------------------------------------------------------------------------
async function executeTransfer(transfer) {
  const from = transfer.sourceSchoolId;
  const to = transfer.destinationSchoolId;
  const oldStudentId = transfer.studentId;

  const student = await Student.findOne({ schoolId: from, studentId: oldStudentId });
  if (!student) {
    // Prefer the id persisted for the planned move. If it differs from the
    // original, a previous attempt may have died after the student was saved at
    // the destination. Do not re-key destination records here: an existing
    // destination student can legitimately own the old id. The move already
    // re-keyed the source records under the planned id before transferring them.
    let already = null;
    if (transfer.movedStudentId) {
      already = await Student.findOne({ schoolId: to, studentId: transfer.movedStudentId });
    }
    if (!already) {
      already = await Student.findOne({ schoolId: to, studentId: oldStudentId });
    }
    if (already) {
      return { alreadyMoved: true, studentName: displayName(already), destinationName: transfer.destinationSchoolName || '', newStudentId: already.studentId };
    }
    throw new Error('The student is no longer enrolled at the source school.');
  }
  if (student.status !== 'active') {
    throw new Error(`The student's status is "${student.status}"; only active students can be transferred.`);
  }
  if (student.isSuspended) {
    throw new Error('The student is suspended. Restore access before the transfer can be completed.');
  }
  const destination = await School.findById(to);
  if (!destination) throw new Error('The destination school no longer exists.');
  if (destination.suspended) throw new Error('The destination school is suspended.');
  if (destination.archived) throw new Error('The destination school is archived.');

  // Student ids are per-school sequences, so the same string can exist on a
  // different student at the destination. If it does, the mover gets a fresh id.
  // A planned id persisted by an earlier attempt is reused so records re-keyed
  // before a crash are not orphaned.
  let newStudentId;
  if (transfer.movedStudentId && transfer.movedStudentId !== oldStudentId) {
    newStudentId = transfer.movedStudentId;
  } else {
    const clash = await Student.exists({ schoolId: to, studentId: oldStudentId });
    newStudentId = clash ? await generateStudentId(to) : oldStudentId;
  }

  // Persist the target id before touching any record. A retry can then finish a
  // partial move under the same identifier.
  if (transfer.movedStudentId !== newStudentId) {
    transfer.movedStudentId = newStudentId;
    await transfer.save();
  }

  // When a destination clash forces a new id, re-key the records at the SOURCE
  // before moving them. Doing this after the move with a (schoolId, oldId)
  // update would also rewrite the existing destination student's records.
  if (newStudentId !== oldStudentId) {
    for (const [M, field] of REKEY_COLLECTIONS) {
      await M.updateMany(
        { schoolId: from, [field]: oldStudentId },
        { $set: { [field]: newStudentId } }
      );
    }
  }

  // 1 — personal records move wholesale. After the re-key above they are held
  // under the id the student will have at the destination.
  for (const M of STRING_STUDENTID_COLLECTIONS) {
    await M.updateMany({ schoolId: from, studentId: newStudentId }, { $set: { schoolId: to } });
  }
  await Notification.updateMany({ schoolId: from, targetStudent: newStudentId }, { $set: { schoolId: to } });
  await Report.updateMany({ schoolId: from, targetId: newStudentId }, { $set: { schoolId: to } });
  await LearningResource.updateMany(
    { schoolId: from, uploadedById: newStudentId, uploadedByType: 'student' },
    { $set: { schoolId: to } }
  );

  // 2 — the guardian account(s). A parent whose other children stay behind is
  // unlinked there and cloned at the destination for this child; a parent with
  // no children left moves outright. A username already present at the
  // destination is treated as the same guardian (names are per-school unique)
  // and the child is attached to it instead of creating a duplicate account.
  const parents = await Parent.find({ schoolId: from, studentIds: oldStudentId });
  for (const parent of parents) {
    const remaining = parent.studentIds.filter((id) => id !== oldStudentId);
    const destExisting = await Parent.findOne({ schoolId: to, username: parent.username });
    // Establish the destination side first. If the process dies between these
    // writes, a retry repeats the attach harmlessly instead of leaving the
    // moved student with no guardian at the destination.
    const attachAtDestination = async () => {
      if (destExisting) {
        if (!destExisting.studentIds.includes(newStudentId)) destExisting.studentIds.push(newStudentId);
        await destExisting.save();
        return;
      }
      const clone = new Parent(parent.toObject());
      clone._id = undefined;
      clone.schoolId = to;
      clone.studentIds = [newStudentId];
      await ensureUniqueParentUsername(clone, to);
      await clone.save();
    };
    if (remaining.length === 0) {
      if (destExisting) {
        await attachAtDestination();
        await Parent.deleteOne({ _id: parent._id });
      } else {
        parent.schoolId = to;
        parent.studentIds = [newStudentId];
        await ensureUniqueParentUsername(parent, to);
        await parent.save();
      }
    } else {
      await attachAtDestination();
      parent.studentIds = remaining;
      await parent.save();
    }
  }

  // 3 — chat participation in the source school's rooms ends with the transfer.
  // The communication matrix and moderation are school-scoped, so a departed
  // student cannot keep writing into rooms the source school still owns; the
  // rooms and their history stay for everyone else in them.
  const participations = await RoomParticipant.find({ userType: 'student', userIdentifier: oldStudentId });
  for (const p of participations) {
    const room = await Room.findById(p.roomId).select('schoolId').lean();
    if (room && String(room.schoolId) === String(from)) {
      await RoomParticipant.deleteOne({ _id: p._id });
    }
  }

  // 4 — the student document itself. Status stays 'active': they are enrolled
  // at the destination now, and the transfer is recorded as history instead.
  student.schoolId = to;
  if (newStudentId !== oldStudentId) student.studentId = newStudentId;
  student.transferredTo = destination.name;
  student.transferredToSchoolId = to;
  student.academicHistory.push({
    type: 'transfer',
    fromGrade: student.grade,
    fromSection: student.section,
    reason: transfer.reason || 'Transferred to another school',
    notes: `${transfer.notes ? `${transfer.notes} ` : ''}(to ${destination.name})`
  });
  await student.save();

  return {
    alreadyMoved: false,
    studentName: transfer.studentName || displayName(student),
    destinationName: destination.name,
    newStudentId
  };
}

async function ensureUniqueParentUsername(parentDoc, schoolId) {
  if (!(await Parent.exists({ schoolId, username: parentDoc.username }))) return;
  let n = 1;
  let candidate;
  do {
    n += 1;
    candidate = `${parentDoc.username}-${n}`;
  } while (await Parent.exists({ schoolId, username: candidate }));
  parentDoc.username = candidate;
}

// Shared validation for creating a request. Returns { error, status } or the
// loaded documents. `code` lets the client show a precise reason.
async function validateDestination(sourceSchoolId, destinationSchoolId) {
  if (!destinationSchoolId || !/^[a-f0-9]{24}$/i.test(String(destinationSchoolId))) {
    return { error: 'Choose a valid destination school from the list.', code: 'invalid_destination', status: 400 };
  }
  if (String(destinationSchoolId) === String(sourceSchoolId)) {
    return { error: 'The destination must be a different school.', code: 'same_school', status: 400 };
  }
  const destination = await School.findById(destinationSchoolId).lean();
  if (!destination) return { error: 'Destination school not found.', code: 'invalid_destination', status: 400 };
  if (destination.archived) {
    return { error: 'The destination school is archived and cannot receive students.', code: 'destination_archived', status: 400 };
  }
  if (destination.suspended) {
    return { error: 'The destination school is suspended and cannot receive students.', code: 'destination_suspended', status: 400 };
  }
  return { destination };
}

async function validateStudent(sourceSchoolId, studentId) {
  if (!studentId) return { error: 'A student is required.', code: 'missing_fields', status: 400 };
  const student = await Student.findOne({ schoolId: sourceSchoolId, studentId: String(studentId) });
  if (!student) return { error: 'Student not found in this school.', code: 'student_not_found', status: 400 };
  const active = await TransferRequest.findOne({
    sourceSchoolId, studentId: String(studentId), status: { $in: ACTIVE_STATUSES }
  }).lean();
  const eligibility = eligibilityOf(student, active);
  if (!eligibility.eligible) {
    return {
      error: eligibility.reason, code: eligibility.code, status: 409,
      transfer: active, student
    };
  }
  return { student };
}

async function validateRequest(req, { studentId, destinationSchoolId }) {
  const sourceSchoolId = req.session.school_id;
  if (!studentId || !destinationSchoolId) {
    return { error: 'A student and a destination school are required.', code: 'missing_fields', status: 400 };
  }
  const destCheck = await validateDestination(sourceSchoolId, destinationSchoolId);
  if (destCheck.error) return destCheck;
  const studentCheck = await validateStudent(sourceSchoolId, studentId);
  if (studentCheck.error) return studentCheck;
  return { destination: destCheck.destination, student: studentCheck.student };
}

// Shared term validation for one request or a bulk batch. All students in a
// batch share the destination, reason, effective date and notes, so an invalid
// shared term rejects the whole submission before anything is written.
function validateTransferTerms({ reason, reasonCode, reasonDetail, notes, effectiveDate }) {
  const code = String(reasonCode || '').trim();
  if (code && !TRANSFER_REASONS.some((r) => r.value === code)) {
    return { error: 'Choose a valid transfer reason.', code: 'invalid_reason', status: 400 };
  }
  const label = String(reason || '').trim() || reasonLabel(code);
  if (!label) return { error: 'A transfer reason is required.', code: 'missing_reason', status: 400 };
  const detail = String(reasonDetail || '').trim().slice(0, 300);
  if (code === 'other' && !detail && !String(notes || '').trim()) {
    return { error: 'Describe the reason when "Other" is selected.', code: 'reason_detail_required', status: 400 };
  }
  const parsedDate = parseDateOnly(effectiveDate);
  if (parsedDate.error) return { error: parsedDate.error, code: 'invalid_effective_date', status: 400 };
  const effective = parsedDate.date || new Date();
  if (effective < todayStart()) {
    return { error: 'The effective date cannot be in the past.', code: 'effective_date_past', status: 400 };
  }
  return {
    code: code || inferReasonCode(label),
    label: label.slice(0, 200),
    detail,
    notes: String(notes || '').trim().slice(0, 1000),
    effective
  };
}

// Creates one request from already-validated inputs. A retry with the same
// idempotency key returns the existing record instead of creating a second.
async function createTransferFromRequest(req, { destination, student, terms, idemKey = '' }) {
  const sourceSchoolId = req.session.school_id;
  const who = actor(req);
  const directorSubmit = isDirector(req.session);
  const sourceSchool = await School.findById(sourceSchoolId).select('name').lean();
  const doc = {
    reference: await nextReference(),
    sourceSchoolId,
    destinationSchoolId: destination._id,
    sourceSchoolName: (sourceSchool && sourceSchool.name) || '',
    destinationSchoolName: destination.name || '',
    studentId: String(student.studentId),
    studentName: displayName(student),
    grade: student.grade,
    section: student.section || '',
    stream: student.stream || '',
    academicYear: student.academicYear || '',
    reason: terms.label,
    reasonCode: terms.code,
    reasonDetail: terms.detail,
    notes: terms.notes,
    effectiveDate: terms.effective,
    requestedBy: who.id,
    requestedByName: who.name,
    requestedByRole: directorSubmit ? 'director' : 'registrar',
    entryPath: directorSubmit ? 'director' : 'registrar',
    status: directorSubmit ? 'released' : 'pending'
  };
  if (idemKey) doc.clientRequestId = idemKey;
  if (directorSubmit) {
    doc.decidedBy = who.id;
    doc.decidedByName = who.name;
    doc.decisionNotes = 'Released by the director on submission.';
    doc.decidedAt = new Date();
  }

  let transfer;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      transfer = await TransferRequest.create(doc);
      break;
    } catch (err) {
      if (err && err.code === 11000 && err.keyPattern && err.keyPattern.reference) {
        doc.reference = await nextReference();
        continue;
      }
      if (err && err.code === 11000 && idemKey) {
        const existing = await TransferRequest.findOne({ clientRequestId: idemKey }).lean();
        if (existing) return { transfer: existing, duplicate: true };
      }
      throw err;
    }
  }
  if (!transfer) throw new Error('Could not allocate a transfer reference.');

  pushEvent(transfer, {
    type: 'created',
    byId: who.id,
    byName: who.name,
    byRole: who.role,
    schoolId: sourceSchoolId,
    schoolName: doc.sourceSchoolName,
    toStatus: 'pending',
    note: directorSubmit
      ? 'Transfer created by the director. It was released immediately; the receiving school must still accept.'
      : 'Transfer request created by the registrar and submitted for director review.'
  });
  if (directorSubmit) {
    pushEvent(transfer, {
      type: 'released',
      byId: who.id,
      byName: who.name,
      byRole: who.role,
      schoolId: sourceSchoolId,
      schoolName: doc.sourceSchoolName,
      fromStatus: 'pending',
      toStatus: 'released',
      note: 'Released on submission. The receiving school must still accept.'
    });
  }
  await transfer.save();

  if (directorSubmit) {
    await notifyRoles(destination._id, ['registrar', 'admin'], {
      title: 'Incoming transfer',
      content: `${transfer.studentName} (Grade ${transfer.grade ?? '—'}) has been released from ${doc.sourceSchoolName}. Awaiting the registrar's acceptance. ${transfer.reference}`,
      id: transfer._id
    });
    await logAudit({
      schoolId: sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_released',
      targetType: 'student',
      targetId: transfer.studentId,
      details: {
        transferId: String(transfer._id), reference: transfer.reference,
        destinationSchoolId: String(destination._id), destinationSchoolName: destination.name,
        reason: transfer.reason
      }
    });
  } else {
    await notifyRoles(sourceSchoolId, ['admin'], {
      title: 'Transfer request',
      content: `${transfer.studentName} is proposed for transfer to ${destination.name} — awaiting your release. ${transfer.reference}`,
      id: transfer._id
    });
    await logAudit({
      schoolId: sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_requested',
      targetType: 'student',
      targetId: transfer.studentId,
      details: {
        transferId: String(transfer._id), reference: transfer.reference,
        destinationSchoolId: String(destination._id), destinationSchoolName: destination.name,
        reason: transfer.reason, effectiveDate: terms.effective
      }
    });
  }
  return { transfer, duplicate: false };
}

// Shared acceptance/retry runner. The caller has already claimed the transfer
// (processing lock held); this method either completes it or records a
// recoverable failure. It never throws.
async function runAcceptance(transfer, req) {
  const who = actor(req);
  const fromStatus = transfer.status;
  const source = await School.findById(transfer.sourceSchoolId).select('name').lean();
  const sourceName = (source && source.name) || transfer.sourceSchoolName || 'the source school';
  try {
    const result = await executeTransfer(transfer);
    transfer.status = 'approved';
    transfer.movedStudentId = result.newStudentId || transfer.movedStudentId || '';
    transfer.completedAt = new Date();
    transfer.processing = false;
    transfer.processingError = '';
    if (!result.alreadyMoved) {
      pushEvent(transfer, {
        type: 'completed',
        byId: who.id,
        byName: who.name,
        byRole: who.role,
        schoolId: transfer.destinationSchoolId,
        schoolName: transfer.destinationSchoolName || '',
        fromStatus,
        toStatus: 'approved',
        note: 'Receiving enrollment updated. The transfer is complete.'
      });
    } else {
      pushEvent(transfer, {
        type: 'completed',
        byId: who.id,
        byName: who.name,
        byRole: who.role,
        schoolId: transfer.destinationSchoolId,
        schoolName: transfer.destinationSchoolName || '',
        fromStatus,
        toStatus: 'approved',
        note: 'Recovered a previously interrupted acceptance: the student was already at the destination.'
      });
    }
    await transfer.save();

    const destination = result.destinationName
      ? result.destinationName
      : (transfer.destinationSchoolName || 'the destination school');
    const details = { transferId: String(transfer._id), reference: transfer.reference || '', reason: transfer.reason || '' };
    await logAudit({
      schoolId: transfer.sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer',
      targetType: 'student',
      targetId: transfer.movedStudentId || transfer.studentId,
      details: { ...details, direction: 'out', destinationSchoolId: String(transfer.destinationSchoolId), destinationSchoolName: destination }
    });
    await logAudit({
      schoolId: transfer.destinationSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer',
      targetType: 'student',
      targetId: transfer.movedStudentId || transfer.studentId,
      details: { ...details, direction: 'in', sourceSchoolId: String(transfer.sourceSchoolId), sourceSchoolName: sourceName }
    });
    await notifyRoles(transfer.sourceSchoolId, ['admin', 'registrar'], {
      title: 'Transfer completed',
      content: `${transfer.studentName} has been enrolled at ${destination}. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    await notifyRoles(transfer.destinationSchoolId, ['admin', 'registrar'], {
      title: 'Student enrolled from transfer',
      content: `${transfer.studentName} joined this school from ${sourceName}. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    return { transfer, error: null };
  } catch (err) {
    transfer.status = 'failed';
    transfer.processing = false;
    transfer.failedAt = new Date();
    transfer.processingError = String(err.message || 'The transfer could not be completed.').slice(0, 500);
    pushEvent(transfer, {
      type: 'failed',
      byId: who.id,
      byName: who.name,
      byRole: who.role,
      schoolId: transfer.destinationSchoolId,
      schoolName: transfer.destinationSchoolName || '',
      fromStatus,
      toStatus: 'failed',
      note: transfer.processingError
    });
    try { await transfer.save(); } catch (saveError) {
      console.error('[transfer.js] failed to persist processing error', saveError);
    }
    await logAudit({
      schoolId: transfer.destinationSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_failed',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference || '', error: transfer.processingError }
    });
    await notifyRoles(transfer.destinationSchoolId, ['admin', 'registrar'], {
      title: 'Transfer processing failed',
      content: `Enrollment for ${transfer.studentName} could not be updated. Open the transfer to review and retry. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    await notifyRoles(transfer.sourceSchoolId, ['admin', 'registrar'], {
      title: 'Transfer processing failed',
      content: `The receiving school could not mark ${transfer.studentName}'s enrollment update as complete. It can be retried safely; review the current record before making further changes. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    return { transfer, error: transfer.processingError };
  }
}

// ---------------------------------------------------------------------------
// GET /meta — vocabulary the client renders. Reasons are server-owned so a
// report and the form can never drift apart.
// ---------------------------------------------------------------------------
router.get('/meta', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  res.json({
    reasons: TRANSFER_REASONS,
    statuses: TRANSFER_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })),
    role: roleOf(req)
  });
});

// ---------------------------------------------------------------------------
// GET /destinations — active schools other than the caller's own. Only the
// administrative fields needed to choose a destination are exposed.
// ---------------------------------------------------------------------------
router.get('/destinations', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const search = String(req.query.search || '').trim();
    const filter = {
      _id: { $ne: req.session.school_id },
      suspended: { $ne: true },
      archived: { $ne: true }
    };
    if (search) {
      const rx = new RegExp(escapeRegex(search), 'i');
      filter.$or = [{ name: rx }, { code: rx }, { region: rx }, { address: rx }];
    }
    const schools = await School.find(filter)
      .select('name code logo region address')
      .sort({ name: 1 })
      .limit(200)
      .lean();
    res.json({
      schools: schools.map((s) => ({
        _id: s._id,
        name: s.name,
        code: s.code || '',
        logo: s.logo || '',
        region: s.region || '',
        address: s.address || '',
        location: [s.region, s.address].filter(Boolean).join(' · '),
        eligible: true
      }))
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /students?search= — eligible/ineligible students at the caller's school.
// Ineligible students stay visible with the reason, because "why can't I move
// this student?" is a question administrators actually need answered.
// ---------------------------------------------------------------------------
router.get('/students', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const schoolId = req.session.school_id;
    const search = String(req.query.search || '').trim();
    const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const filter = { schoolId };
    if (search) {
      // Each word must match a name part or the student id, so a full name
      // such as "Hana Bekele" finds the same student as "Bekele Hana".
      const tokens = search.split(/\s+/).filter(Boolean).slice(0, 4);
      filter.$and = tokens.map((token) => {
        const rx = new RegExp(escapeRegex(token), 'i');
        return { $or: [{ firstName: rx }, { lastName: rx }, { studentId: rx }] };
      });
    }
    const students = await Student.find(filter)
      .select('studentId firstName lastName grade section stream status isSuspended profileImage academicYear')
      .sort({ firstName: 1, lastName: 1, studentId: 1 })
      .limit(limit)
      .lean();
    const ids = students.map((s) => s.studentId);
    const active = ids.length
      ? await TransferRequest.find({
        sourceSchoolId: schoolId,
        studentId: { $in: ids },
        status: { $in: ACTIVE_STATUSES }
      }).select('studentId status reference').lean()
      : [];
    const activeByStudent = new Map(active.map((t) => [t.studentId, t]));
    res.json({
      students: students.map((s) => ({
        ...s,
        name: displayName(s),
        eligibility: eligibilityOf(s, activeByStudent.get(s.studentId))
      })),
      total: students.length
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Register query builder. Every branch starts from the caller's school, so no
// combination of filters can reach another school's records.
// ---------------------------------------------------------------------------
async function registerFilter(req, school = req.session.school_id) {
  const schoolId = school;
  const q = req.query;
  const and = [];

  const direction = String(q.direction || '').trim();
  if (direction === 'outgoing') and.push({ sourceSchoolId: schoolId });
  else if (direction === 'incoming') and.push({ destinationSchoolId: schoolId });
  else and.push({ $or: [{ sourceSchoolId: schoolId }, { destinationSchoolId: schoolId }] });

  const statuses = String(q.status || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => TRANSFER_STATUSES.includes(s));
  if (statuses.length) and.push({ status: { $in: statuses } });

  if (q.attention === '1' || q.attention === 'true') {
    and.push(isDirector(req.session)
      ? { sourceSchoolId: schoolId, status: { $in: ['pending', 'info_requested'] } }
      : {
        $or: [
          { sourceSchoolId: schoolId, status: 'info_requested' },
          { destinationSchoolId: schoolId, status: { $in: ['released', 'failed'] } }
        ]
      });
  }

  const destination = String(q.destinationSchoolId || '').trim();
  if (destination && /^[a-f0-9]{24}$/i.test(destination)) {
    and.push({ destinationSchoolId: destination });
  }
  if (q.grade) {
    const grade = parseInt(q.grade, 10);
    if (Number.isFinite(grade)) and.push({ grade });
  }
  if (q.section) and.push({ section: String(q.section) });
  if (q.reason) {
    const code = String(q.reason);
    and.push({
      $or: [
        { reasonCode: code },
        { reason: reasonLabel(code) || String(q.reason) }
      ]
    });
  }
  if (q.initiatedBy) {
    const value = String(q.initiatedBy);
    if (value === 'registrar' || value === 'director') and.push({ requestedByRole: value });
    else if (/^[a-f0-9]{24}$/i.test(value)) and.push({ requestedBy: value });
  }
  if (q.from || q.to) {
    const range = {};
    if (q.from) {
      const parsed = parseDateOnly(q.from);
      if (!parsed.error) range.$gte = parsed.date;
    }
    if (q.to) {
      const parsed = parseDateOnly(q.to);
      if (!parsed.error) {
        const end = new Date(parsed.date);
        end.setHours(23, 59, 59, 999);
        range.$lte = end;
      }
    }
    if (Object.keys(range).length) and.push({ createdAt: range });
  }
  if (q.year) {
    const year = parseInt(q.year, 10);
    if (year >= 2000 && year <= 2100) {
      and.push({ createdAt: { $gte: new Date(year, 0, 1), $lt: new Date(year + 1, 0, 1) } });
    }
  }

  const search = String(q.search || '').trim();
  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    const matchingSchools = await School.find({ name: rx }).select('_id').limit(50).lean();
    and.push({
      $or: [
        { studentName: rx },
        { studentId: rx },
        { reference: rx },
        { destinationSchoolName: rx },
        { sourceSchoolName: rx },
        ...(matchingSchools.length ? [{ destinationSchoolId: { $in: matchingSchools.map((s) => s._id) } }] : [])
      ]
    });
  }

  if (!and.length) return {};
  return and.length === 1 ? and[0] : { $and: and };
}

const SORT_MAP = {
  recent: { createdAt: -1, _id: -1 },
  oldest: { createdAt: 1, _id: 1 },
  reference: { reference: 1, _id: 1 },
  student: { studentName: 1, _id: 1 },
  destination: { destinationSchoolName: 1, _id: 1 },
  effective: { effectiveDate: 1, createdAt: 1 },
  updated: { updatedAt: -1, _id: -1 },
  status: { status: 1, createdAt: -1 }
};

function sortFor(query) {
  const key = String(query.sort || (query.dir === 'oldest' ? 'oldest' : 'recent'));
  const sort = { ...(SORT_MAP[key] || SORT_MAP.recent) };
  if (String(query.dir || '') === 'desc' && !['recent', 'oldest', 'updated'].includes(key)) {
    for (const field of Object.keys(sort)) {
      if (field !== '_id') sort[field] = -sort[field];
    }
  }
  return sort;
}

// ---------------------------------------------------------------------------
// GET /overview — real aggregate cards for the caller's school. Each count is
// a distinct predicate; no transfer is counted twice inside one category.
// ---------------------------------------------------------------------------
router.get('/overview', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  const schoolId = req.session.school_id;
  const involved = { $or: [{ sourceSchoolId: schoolId }, { destinationSchoolId: schoolId }] };
  const director = isDirector(req.session);

  const actionFilter = director
    ? { sourceSchoolId: schoolId, status: { $in: ['pending', 'info_requested'] } }
    : {
      $or: [
        { sourceSchoolId: schoolId, status: 'info_requested' },
        { destinationSchoolId: schoolId, status: { $in: ['released', 'failed'] } }
      ]
    };

  const startOfYear = new Date(new Date().getFullYear(), 0, 1);
  try {
    const [
      total, awaitingDirector, awaitingReceiving, completed, actionRequired,
      rejected, declined, cancelled, failed, approvedThisYear, avgRows
    ] = await Promise.all([
      TransferRequest.countDocuments(involved),
      TransferRequest.countDocuments({ sourceSchoolId: schoolId, status: 'pending' }),
      TransferRequest.countDocuments({
        ...involved,
        status: { $in: ['released', 'info_requested', 'failed'] }
      }),
      TransferRequest.countDocuments({ ...involved, status: 'approved' }),
      TransferRequest.countDocuments(actionFilter),
      TransferRequest.countDocuments({ sourceSchoolId: schoolId, status: 'rejected' }),
      TransferRequest.countDocuments({ ...involved, status: 'declined' }),
      TransferRequest.countDocuments({ ...involved, status: 'cancelled' }),
      TransferRequest.countDocuments({ ...involved, status: 'failed' }),
      TransferRequest.countDocuments({
        ...involved,
        status: 'approved',
        completedAt: { $gte: startOfYear }
      }),
      TransferRequest.aggregate([
        {
          $match: {
            $or: [
              { sourceSchoolId: new mongoose.Types.ObjectId(req.session.school_id) },
              { destinationSchoolId: new mongoose.Types.ObjectId(req.session.school_id) }
            ],
            status: 'approved',
            completedAt: { $ne: null },
            createdAt: { $ne: null }
          }
        },
        {
          $project: {
            days: { $divide: [{ $subtract: ['$completedAt', '$createdAt'] }, 86400000] }
          }
        },
        { $group: { _id: null, average: { $avg: '$days' }, sampleSize: { $sum: 1 } } }
      ])
    ]);

    const avg = avgRows[0] || null;
    res.json({
      total,
      awaitingDirector,
      awaitingReceiving,
      completed,
      actionRequired,
      rejected,
      declined,
      cancelled,
      failed,
      approvedThisYear,
      actionLabel: director ? 'Needs your decision' : 'Needs action',
      averageProcessingDays: avg && Number.isFinite(avg.average)
        ? Math.round(avg.average * 10) / 10
        : null,
      averageSampleSize: (avg && avg.sampleSize) || 0,
      role: roleOf(req)
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /all — the register. Pagination/filtering/sorting are additive; the
// original `{ transfers, schools }` shape is preserved for existing callers.
// ---------------------------------------------------------------------------
router.get('/all', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const filter = await registerFilter(req);
    const paged = req.query.page != null || req.query.limit != null;
    const requestedLimit = parseInt(req.query.limit, 10);
    const limit = paged
      ? Math.min(100, Math.max(1, requestedLimit || 15))
      : Math.min(200, Math.max(1, requestedLimit || 200));
    const total = await TransferRequest.countDocuments(filter);
    const pages = Math.max(1, Math.ceil(total / limit));
    const requestedPage = Math.max(1, parseInt(req.query.page, 10) || 1);
    const page = Math.min(requestedPage, pages);

    const transfers = await TransferRequest.find(filter)
      .sort(sortFor(req.query))
      .skip((page - 1) * limit)
      .limit(limit)
      .select('-events -infoRequests -documents.filePath')
      .lean();

    const schoolIds = [...new Set(transfers.flatMap((t) => [String(t.sourceSchoolId), String(t.destinationSchoolId)]))];
    const schools = await School.find({ _id: { $in: schoolIds } }).select('name code logo').lean();

    const payload = {
      transfers: transfers.map((t) => ({
        ...t,
        documentCount: Array.isArray(t.documents) ? t.documents.length : 0,
        // The register only needs metadata, never a storage path.
        documents: undefined
      })),
      schools: schools.map((s) => ({ _id: s._id, name: s.name, code: s.code || '', logo: s.logo || '' })),
      total,
      page,
      pages,
      limit
    };

    if (req.query.meta === '1') {
      payload.reasons = TRANSFER_REASONS;
      payload.statuses = TRANSFER_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] }));
      payload.sections = await Student.distinct('section', { schoolId: req.session.school_id });
      payload.grades = await Student.distinct('grade', { schoolId: req.session.school_id });
      payload.years = await TransferRequest.distinct('createdAt', {
        $or: [{ sourceSchoolId: req.session.school_id }, { destinationSchoolId: req.session.school_id }]
      }).then((dates) => [...new Set((dates || []).map((d) => new Date(d).getFullYear()))].sort((a, b) => b - a));
      const destinations = await School.find({
        _id: { $ne: req.session.school_id }, suspended: { $ne: true }, archived: { $ne: true }
      }).select('name code logo region address').sort({ name: 1 }).lean();
      payload.destinations = destinations.map((s) => ({
        _id: s._id,
        name: s.name,
        code: s.code || '',
        logo: s.logo || '',
        region: s.region || '',
        location: [s.region, s.address].filter(Boolean).join(' · ')
      }));
      payload.role = roleOf(req);
    }

    res.json(payload);
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /report — aggregates for the selected period/direction. Every metric is
// computed from stored records; nothing is estimated.
// ---------------------------------------------------------------------------
router.get('/report', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const filter = await registerFilter(req, new mongoose.Types.ObjectId(req.session.school_id));
    const total = await TransferRequest.countDocuments(filter);
    const [statusRows, reasonRows, gradeRows, yearRows, destinationRows, processingRows] = await Promise.all([
      TransferRequest.aggregate([{ $match: filter }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
      TransferRequest.aggregate([
        { $match: filter },
        { $group: { _id: { $ifNull: ['$reasonCode', ''] }, label: { $first: '$reason' }, count: { $sum: 1 } } }
      ]),
      TransferRequest.aggregate([{ $match: filter }, { $group: { _id: '$grade', count: { $sum: 1 } } }]),
      TransferRequest.aggregate([
        { $match: filter },
        { $group: { _id: { $year: '$createdAt' }, count: { $sum: 1 } } }
      ]),
      TransferRequest.aggregate([
        { $match: filter },
        { $group: { _id: '$destinationSchoolId', name: { $first: '$destinationSchoolName' }, count: { $sum: 1 } } }
      ]),
      TransferRequest.aggregate([
        {
          $match: {
            $and: [
              filter,
              { status: 'approved', completedAt: { $ne: null }, createdAt: { $ne: null } }
            ]
          }
        },
        { $project: { days: { $divide: [{ $subtract: ['$completedAt', '$createdAt'] }, 86400000] } } },
        { $group: { _id: null, average: { $avg: '$days' }, samples: { $sum: 1 } } }
      ])
    ]);

    const statusCounts = Object.fromEntries(statusRows.map((r) => [r._id, r.count]));
    const processing = processingRows[0] || null;
    res.json({
      total,
      statusCounts,
      byStatus: statusRows
        .map((r) => ({ value: r._id, label: STATUS_LABELS[r._id] || r._id, count: r.count }))
        .sort((a, b) => b.count - a.count),
      byReason: reasonRows
        .map((r) => ({
          value: r._id || 'unspecified',
          label: reasonLabel(r._id, r.label) || r.label || 'Not recorded',
          count: r.count
        }))
        .sort((a, b) => b.count - a.count),
      byGrade: gradeRows
        .filter((r) => r._id != null)
        .map((r) => ({ grade: r._id, count: r.count }))
        .sort((a, b) => a.grade - b.grade),
      byYear: yearRows
        .filter((r) => r._id != null)
        .map((r) => ({ year: r._id, count: r.count }))
        .sort((a, b) => b.year - a.year),
      byDestination: destinationRows
        .map((r) => ({ id: r._id, name: r.name || 'Destination school', count: r.count }))
        .sort((a, b) => b.count - a.count),
      accepted: statusCounts.approved || 0,
      rejected: (statusCounts.rejected || 0) + (statusCounts.declined || 0),
      pending: (statusCounts.pending || 0) + (statusCounts.released || 0)
        + (statusCounts.info_requested || 0) + (statusCounts.failed || 0),
      averageProcessingDays: processing && Number.isFinite(processing.average)
        ? Math.round(processing.average * 10) / 10
        : null,
      averageSampleSize: (processing && processing.samples) || 0,
      generatedAt: new Date().toISOString()
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /export.csv — the register as a spreadsheet. Uses the same school-scoped
// filter as the page, caps the row count, and audits the export.
// ---------------------------------------------------------------------------
router.get('/export.csv', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const filter = await registerFilter(req);
    const rows = await TransferRequest.find(filter)
      .sort({ createdAt: -1 })
      .limit(5001)
      .lean();
    const truncated = rows.length > 5000;
    const exportRows = truncated ? rows.slice(0, 5000) : rows;
    if (truncated) res.setHeader('X-Transfer-Export-Truncated', '1');
    const cell = (value) => {
      let text = value === null || value === undefined ? '' : String(value);
      if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
      return `"${text.replace(/"/g, '""')}"`;
    };
    // Effective dates are calendar dates, not instants. Read the local parts so
    // a midnight stored at UTC+3 is not exported as the previous day.
    const calendarDate = (value) => {
      if (!value) return '';
      const date = new Date(value);
      if (Number.isNaN(date.getTime())) return '';
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
    };
    const header = [
      'Reference', 'Student', 'Student ID', 'Grade', 'Section', 'Origin school',
      'Destination school', 'Reason', 'Effective date', 'Requested date',
      'Initiated by', 'Status', 'Released by', 'Released at', 'Receiver decision',
      'Receiver decided by', 'Completed at', 'Notes'
    ];
    const lines = [header.map(cell).join(',')];
    for (const t of exportRows) {
      const receiverDecision = t.status === 'approved'
        ? 'Accepted'
        : t.status === 'declined'
          ? 'Declined'
          : t.status === 'failed' ? 'Acceptance failed' : '';
      lines.push([
        t.reference || '', t.studentName || '', t.studentId || '', t.grade ?? '', t.section || '',
        t.sourceSchoolName || '', t.destinationSchoolName || '', reasonLabel(t.reasonCode, t.reason) || t.reason || '',
        calendarDate(t.effectiveDate),
        t.createdAt ? new Date(t.createdAt).toISOString() : '',
        t.requestedByName || '', STATUS_LABELS[t.status] || t.status,
        t.decidedByName || '', t.decidedAt ? new Date(t.decidedAt).toISOString() : '',
        t.acceptNotes ? `${receiverDecision}: ${t.acceptNotes}` : receiverDecision,
        t.acceptedByName || '', t.completedAt ? new Date(t.completedAt).toISOString() : '',
        t.notes || ''
      ].map(cell).join(','));
    }
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: req.session.admin_id,
      action: 'data_export',
      targetType: 'export',
      targetId: 'transfers',
      details: { dataset: 'transfers', format: 'csv', records: rows.length, mode: 'transfer-register' }
    });
    res.header('Content-Type', 'text/csv; charset=utf-8');
    res.attachment(`transfer-register-${new Date().toISOString().slice(0, 10)}.csv`);
    res.send(String.fromCharCode(0xfeff) + lines.join('\r\n'));
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST / — submit a request. The registrar queues it for the director; a
// director of the source school submits and it releases at once. Neither path
// moves the student: only the receiving school's acceptance does.
// ---------------------------------------------------------------------------
router.post('/', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  const {
    studentId, destinationSchoolId, reason, reasonCode, reasonDetail,
    notes, effectiveDate, clientRequestId
  } = req.body || {};
  try {
    const sourceSchoolId = req.session.school_id;
    // Idempotency is checked before eligibility: a retry of the very request
    // that created the transfer must return that transfer, not a duplicate
    // error caused by its own active row.
    const idem = String(clientRequestId || '').trim().slice(0, 100);
    if (idem) {
      const existing = await TransferRequest.findOne({ clientRequestId: idem }).lean();
      if (existing) {
        if (String(existing.sourceSchoolId) !== String(sourceSchoolId)) {
          return res.status(409).json({ error: 'This submission key is already in use.', code: 'idempotency_conflict' });
        }
        return res.status(200).json({ transfer: transferForClient(existing), duplicate: true });
      }
    }

    const check = await validateRequest(req, { studentId, destinationSchoolId });
    if (check.error) return res.status(check.status || 400).json({ error: check.error, code: check.code });
    const terms = validateTransferTerms({ reason, reasonCode, reasonDetail, notes, effectiveDate });
    if (terms.error) return res.status(terms.status || 400).json({ error: terms.error, code: terms.code });

    const result = await createTransferFromRequest(req, {
      destination: check.destination, student: check.student, terms, idemKey: idem
    });
    if (result.duplicate) {
      return res.status(200).json({ transfer: transferForClient(result.transfer), duplicate: true });
    }
    res.status(201).json({ transfer: transferForClient(result.transfer) });
  } catch (err) {
    if (err && err.code === 11000) {
      return res.status(409).json({ error: 'An active transfer already exists for this student.', code: 'existing_transfer' });
    }
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /bulk — submit the same destination, reason and effective date for
// several students at once. Each student still gets their own request record,
// reference and eligibility check; ineligible students are reported in
// `skipped` rather than failing the whole batch. A retry with the same batch
// clientRequestId returns already-created items in `duplicates`.
// ---------------------------------------------------------------------------
const MAX_BULK_TRANSFERS = 50;

router.post('/bulk', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  const {
    studentIds, destinationSchoolId, reason, reasonCode, reasonDetail,
    notes, effectiveDate, clientRequestId
  } = req.body || {};
  try {
    const sourceSchoolId = req.session.school_id;
    if (!Array.isArray(studentIds)) {
      return res.status(400).json({ error: 'Choose at least one student to transfer.', code: 'missing_fields' });
    }
    const ids = [...new Set(studentIds.map((id) => String(id || '').trim()).filter(Boolean))];
    if (!ids.length) {
      return res.status(400).json({ error: 'Choose at least one student to transfer.', code: 'missing_fields' });
    }
    if (ids.length > MAX_BULK_TRANSFERS) {
      return res.status(400).json({
        error: `You can submit up to ${MAX_BULK_TRANSFERS} students at a time.`,
        code: 'too_many_students'
      });
    }
    if (!destinationSchoolId) {
      return res.status(400).json({ error: 'A student and a destination school are required.', code: 'missing_fields' });
    }
    const destCheck = await validateDestination(sourceSchoolId, destinationSchoolId);
    if (destCheck.error) return res.status(destCheck.status || 400).json({ error: destCheck.error, code: destCheck.code });
    const terms = validateTransferTerms({ reason, reasonCode, reasonDetail, notes, effectiveDate });
    if (terms.error) return res.status(terms.status || 400).json({ error: terms.error, code: terms.code });

    const batchKey = String(clientRequestId || '').trim().slice(0, 80);
    if (batchKey) {
      const clash = await TransferRequest.findOne({
        clientRequestId: new RegExp(`^${escapeRegex(batchKey)}:`)
      }).select('sourceSchoolId').lean();
      if (clash && String(clash.sourceSchoolId) !== String(sourceSchoolId)) {
        return res.status(409).json({ error: 'This submission key is already in use.', code: 'idempotency_conflict' });
      }
    }

    const created = [];
    const duplicates = [];
    const skipped = [];

    for (const studentId of ids) {
      const idemKey = batchKey ? `${batchKey}:${studentId}`.slice(0, 100) : '';
      if (idemKey) {
        const existing = await TransferRequest.findOne({ clientRequestId: idemKey }).lean();
        if (existing) {
          if (String(existing.sourceSchoolId) !== String(sourceSchoolId)) {
            skipped.push({ studentId, name: '', code: 'idempotency_conflict', reason: 'This submission key is already in use.' });
          } else {
            duplicates.push(transferForClient(existing));
          }
          continue;
        }
      }
      const studentCheck = await validateStudent(sourceSchoolId, studentId);
      if (studentCheck.error) {
        skipped.push({
          studentId,
          name: studentCheck.student ? displayName(studentCheck.student) : '',
          code: studentCheck.code || 'ineligible',
          reason: studentCheck.error
        });
        continue;
      }
      const name = displayName(studentCheck.student);
      try {
        const result = await createTransferFromRequest(req, {
          destination: destCheck.destination, student: studentCheck.student, terms, idemKey
        });
        if (result.duplicate) duplicates.push(transferForClient(result.transfer));
        else created.push(transferForClient(result.transfer));
      } catch (err) {
        if (err && err.code === 11000) {
          skipped.push({
            studentId, name, code: 'existing_transfer',
            reason: 'An active transfer already exists for this student.'
          });
        } else {
          console.error('[transfer.js] bulk item', req.method, req.originalUrl, err);
          skipped.push({
            studentId, name, code: 'error',
            reason: 'The transfer request could not be created. Try again.'
          });
        }
      }
    }

    res.status(created.length ? 201 : 200).json({
      created,
      duplicates,
      skipped,
      totalRequested: ids.length,
      createdCount: created.length,
      duplicateCount: duplicates.length,
      skippedCount: skipped.length
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// GET /:id — one transfer with its timeline, documents and the actions the
// caller may actually perform. Non-participating schools get a 404 so the
// endpoint does not confirm that a record exists.
// ---------------------------------------------------------------------------
router.get('/:id', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const transfer = await TransferRequest.findById(req.params.id);
    if (!transfer) return res.status(404).json({ error: 'Transfer request not found.' });
    const side = sideOf(req, transfer);
    if (!side) return res.status(404).json({ error: 'Transfer request not found.' });

    const [source, destination] = await Promise.all([
      School.findById(transfer.sourceSchoolId).select('name code region address logo').lean(),
      School.findById(transfer.destinationSchoolId).select('name code region address logo').lean()
    ]);
    // Before an acceptance is attempted, the destination may already have an
    // unrelated student with the same per-school id. Never show or link that
    // student as if they were the incoming child.
    const canLookupStudent = side === 'source' || Boolean(transfer.acceptedAt);
    const student = canLookupStudent ? await Student.findOne({
      schoolId: side === 'source' ? transfer.sourceSchoolId : transfer.destinationSchoolId,
      studentId: side === 'source'
        ? transfer.studentId
        : (transfer.movedStudentId || transfer.studentId)
    }).select('studentId firstName lastName grade section stream status isSuspended profileImage admissionDate').lean() : null;

    const director = isDirector(req.session);
    const registrar = isRegistrar(req.session);
    const active = ACTIVE_STATUSES.includes(transfer.status);
    // A stale lock is reclaimable by accept/retry, but it still means an
    // acceptance was attempted. Decline, info requests and cancellation must
    // not race a recovery or strand a partially moved student.
    const attemptStarted = acceptanceHasStarted(transfer);
    const locked = transfer.processing === true && !processingIsStale(transfer);
    const permissions = {
      canRelease: director && side === 'source' && transfer.status === 'pending'
        && String(transfer.requestedBy) !== String(req.session.admin_id || ''),
      canReject: director && side === 'source' && transfer.status === 'pending'
        && String(transfer.requestedBy) !== String(req.session.admin_id || ''),
      canAccept: registrar && side === 'destination' && transfer.status === 'released' && !locked,
      canDecline: registrar && side === 'destination' && ['released', 'info_requested'].includes(transfer.status) && !attemptStarted,
      canRequestInfo: registrar && side === 'destination' && transfer.status === 'released' && !attemptStarted,
      canProvideInfo: (registrar || director) && side === 'source' && transfer.status === 'info_requested',
      canRetry: registrar && side === 'destination' && transfer.status === 'failed' && !locked,
      canCancel: ['pending', 'released', 'info_requested'].includes(transfer.status) && side === 'source'
        && !attemptStarted && (director || (registrar && transfer.status === 'pending')),
      canUploadDocuments: active && !transfer.processing && (side === 'source' || side === 'destination'),
      canDeleteDocuments: active && !transfer.processing && side === 'source'
    };

    const timeline = buildTimeline(transfer).map((event) => ({
      ...event,
      schoolName: event.schoolName
        || (String(event.schoolId) === String(transfer.sourceSchoolId) ? (source && source.name) : (destination && destination.name))
        || ''
    }));

    const plain = transfer.toObject();
    delete plain.events;
    plain.documents = (plain.documents || []).map((doc) => ({
      _id: doc._id,
      fileName: doc.fileName,
      mimeType: doc.mimeType,
      sizeBytes: doc.sizeBytes,
      category: doc.category,
      uploadedBy: doc.uploadedBy,
      uploadedByName: doc.uploadedByName,
      uploadedAt: doc.uploadedAt,
      downloadUrl: `/transfer/${transfer._id}/documents/${doc._id}/download`,
      canDelete: Boolean(permissions.canDeleteDocuments
        && (director || String(doc.uploadedBy) === String(req.session.admin_id || '')))
    }));

    res.json({
      transfer: plain,
      timeline,
      permissions,
      side,
      student: student
        ? {
          studentId: student.studentId,
          name: displayName(student),
          grade: student.grade,
          section: student.section,
          stream: student.stream,
          status: student.status,
          isSuspended: student.isSuspended,
          profileImage: student.profileImage,
          admissionDate: student.admissionDate
        }
        : null,
      schools: {
        source: source ? { _id: source._id, name: source.name, code: source.code || '', region: source.region || '', address: source.address || '', logo: source.logo || '' } : null,
        destination: destination ? { _id: destination._id, name: destination.name, code: destination.code || '', region: destination.region || '', address: destination.address || '', logo: destination.logo || '' } : null
      }
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/decision — the source director releases or rejects. A director's
// own submission never lands here (it released on POST), so there is no
// self-approval path. Releasing does not move the student.
// ---------------------------------------------------------------------------
router.post('/:id/decision', requireAdmin, async (req, res) => {
  if (!isDirector(req.session)) {
    return res.status(403).json({ error: 'Only the director can approve or reject a transfer.' });
  }
  const { decision, notes } = req.body || {};
  if (decision !== 'approved' && decision !== 'rejected') {
    return res.status(400).json({ error: 'decision must be "approved" or "rejected".' });
  }
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    if (String(existing.sourceSchoolId) !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'Only the school the student is leaving can decide this request.' });
    }
    if (String(existing.requestedBy) === String(req.session.admin_id || '')) {
      return res.status(400).json({ error: 'You cannot decide a request you submitted yourself.' });
    }

    const who = actor(req);
    const now = new Date();
    const patch = {
      decidedBy: who.id,
      decidedByName: who.name,
      decisionNotes: String(notes || '').trim().slice(0, 500),
      decidedAt: now
    };
    const nextStatus = decision === 'approved' ? 'released' : 'rejected';
    const transfer = await TransferRequest.findOneAndUpdate(
      { _id: existing._id, sourceSchoolId: req.session.school_id, status: 'pending' },
      {
        $set: { ...patch, status: nextStatus },
        $push: {
          events: {
            type: nextStatus === 'released' ? 'released' : 'rejected',
            at: now,
            byId: who.id,
            byName: who.name,
            byRole: who.role,
            schoolId: existing.sourceSchoolId,
            schoolName: existing.sourceSchoolName || '',
            note: patch.decisionNotes || (nextStatus === 'released'
              ? 'Released to the receiving school. Acceptance is still pending.'
              : 'The transfer request was rejected.'),
            fromStatus: 'pending',
            toStatus: nextStatus
          }
        }
      },
      { returnDocument: 'after' }
    );
    if (!transfer) {
      return res.status(409).json({ error: 'This request has already been decided.', code: 'invalid_state' });
    }

    if (nextStatus === 'rejected') {
      const content = `The transfer request for ${transfer.studentName} was rejected${transfer.decisionNotes ? `: ${transfer.decisionNotes}` : ''}. ${transfer.reference || ''}`.trim();
      await notifyRoles(transfer.sourceSchoolId, ['admin', 'registrar'], {
        title: 'Transfer rejected', content, id: transfer._id
      });
      await logAudit({
        schoolId: transfer.sourceSchoolId,
        actorType: 'admin',
        actorId: who.id,
        action: 'student_transfer_rejected',
        targetType: 'student',
        targetId: transfer.studentId,
        details: {
          transferId: String(transfer._id), reference: transfer.reference,
          destinationSchoolId: String(transfer.destinationSchoolId),
          destinationSchoolName: transfer.destinationSchoolName,
          reason: transfer.reason, note: transfer.decisionNotes
        }
      });
      return res.json({ transfer: transferForClient(transfer) });
    }

    await notifyRoles(transfer.destinationSchoolId, ['registrar', 'admin'], {
      title: 'Incoming transfer',
      content: `${transfer.studentName} has been released from ${transfer.sourceSchoolName || 'the sending school'}. Accept or decline the transfer. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    await logAudit({
      schoolId: transfer.sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_released',
      targetType: 'student',
      targetId: transfer.studentId,
      details: {
        transferId: String(transfer._id), reference: transfer.reference,
        destinationSchoolId: String(transfer.destinationSchoolId),
        destinationSchoolName: transfer.destinationSchoolName,
        reason: transfer.reason
      }
    });
    res.json({ transfer: transferForClient(transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    return res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/accept — the RECEIVING school's registrar accepts or declines.
// Acceptance is the only path that moves the student, and the request is only
// marked approved after the data move succeeds.
// ---------------------------------------------------------------------------
router.post('/:id/accept', requireAdmin, async (req, res) => {
  if (!isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Only the receiving school\'s registrar can accept or decline a transfer.' });
  }
  const { decision, notes } = req.body || {};
  if (decision !== 'accepted' && decision !== 'declined') {
    return res.status(400).json({ error: 'decision must be "accepted" or "declined".' });
  }
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    if (String(existing.destinationSchoolId) !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'Only the receiving school can accept or decline this transfer.' });
    }

    const who = actor(req);
    const note = String(notes || '').trim().slice(0, 500);

    if (decision === 'declined') {
      if (note.length < 3) {
        return res.status(400).json({ error: 'A reason is required to decline a transfer.', code: 'reason_required' });
      }
      const now = new Date();
      const transfer = await TransferRequest.findOneAndUpdate(
        {
          _id: existing._id, destinationSchoolId: req.session.school_id,
          status: { $in: ['released', 'info_requested'] }, processing: { $ne: true }, acceptedAt: null
        },
        {
          $set: {
            status: 'declined',
            acceptedBy: who.id,
            acceptedByName: who.name,
            acceptNotes: note,
            acceptedAt: now
          },
          $push: {
            events: {
              type: 'declined',
              at: now,
              byId: who.id,
              byName: who.name,
              byRole: who.role,
              schoolId: existing.destinationSchoolId,
              schoolName: existing.destinationSchoolName || '',
              note,
              fromStatus: existing.status,
              toStatus: 'declined'
            }
          }
        },
        { returnDocument: 'after' }
      );
      if (!transfer) {
        return res.status(409).json({ error: 'This request is no longer awaiting the receiving school.', code: 'invalid_state' });
      }
      await notifyRoles(transfer.sourceSchoolId, ['admin', 'registrar'], {
        title: 'Transfer declined',
        content: `The receiving school declined the transfer of ${transfer.studentName}. The student stays enrolled with you — ${note}. ${transfer.reference || ''}`.trim(),
        id: transfer._id
      });
      await logAudit({
        schoolId: transfer.sourceSchoolId,
        actorType: 'admin',
        actorId: who.id,
        action: 'student_transfer_declined',
        targetType: 'student',
        targetId: transfer.studentId,
        details: {
          transferId: String(transfer._id), reference: transfer.reference,
          destinationSchoolId: String(transfer.destinationSchoolId),
          destinationSchoolName: transfer.destinationSchoolName,
          reason: transfer.reason, note
        }
      });
      return res.json({ transfer: transferForClient(transfer) });
    }

    // Claim the transfer before moving anyone. `processing` is the lock: two
    // registrars (or a retry racing an accept) can never both run the move.
    if (existing.status !== 'released') {
      return res.status(400).json({
        error: existing.status === 'failed'
          ? 'This transfer needs to be retried, not accepted again.'
          : 'This transfer is not awaiting the receiving school.',
        code: 'invalid_state'
      });
    }
    const now = new Date();
    const claimed = await TransferRequest.findOneAndUpdate(
      { _id: existing._id, status: 'released', ...reclaimOrFreeProcessing() },
      {
        $set: {
          acceptedBy: who.id,
          acceptedByName: who.name,
          acceptNotes: note,
          acceptedAt: now,
          processing: true,
          processingStartedAt: now,
          processingError: ''
        }
      },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      return res.status(409).json({ error: 'This transfer is already being processed.', code: 'processing' });
    }

    const result = await runAcceptance(claimed, req);
    if (result.error) {
      return res.status(409).json({
        error: `Enrollment could not be completed: ${result.error}`,
        code: 'processing_failed',
        transfer: transferForClient(result.transfer)
      });
    }
    res.json({ transfer: transferForClient(result.transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/retry — retry a failed enrollment update. Only the receiving
// school's registrar may retry, and only while the transfer is failed. The
// current server state is re-read before the move is attempted again.
// ---------------------------------------------------------------------------
router.post('/:id/retry', requireAdmin, async (req, res) => {
  if (!isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Only the receiving school\'s registrar can retry this transfer.' });
  }
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    if (String(existing.destinationSchoolId) !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'Only the receiving school can retry this transfer.' });
    }
    if (existing.status !== 'failed') {
      return res.status(409).json({ error: 'Only a failed transfer can be retried.', code: 'invalid_state', transfer: transferForClient(existing) });
    }
    const who = actor(req);
    const now = new Date();
    const claimed = await TransferRequest.findOneAndUpdate(
      { _id: existing._id, status: 'failed', ...reclaimOrFreeProcessing() },
      {
        $set: { processing: true, processingStartedAt: now, processingError: '' },
        $push: {
          events: {
            type: 'retried',
            at: now,
            byId: who.id,
            byName: who.name,
            byRole: who.role,
            schoolId: existing.destinationSchoolId,
            schoolName: existing.destinationSchoolName || '',
            note: 'Enrollment update retried by the receiving registrar.',
            fromStatus: 'failed',
            toStatus: 'failed'
          }
        }
      },
      { returnDocument: 'after' }
    );
    if (!claimed) {
      return res.status(409).json({ error: 'This transfer is already being processed.', code: 'processing' });
    }
    const result = await runAcceptance(claimed, req);
    if (result.error) {
      return res.status(409).json({
        error: `Enrollment still could not be completed: ${result.error}`,
        code: 'processing_failed',
        transfer: transferForClient(result.transfer)
      });
    }
    res.json({ transfer: transferForClient(result.transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/request-info — the receiving registrar asks the source for more
// information. The transfer stays active and nothing moves.
// ---------------------------------------------------------------------------
router.post('/:id/request-info', requireAdmin, async (req, res) => {
  if (!isRegistrar(req.session)) {
    return res.status(403).json({ error: 'Only the receiving school\'s registrar can request more information.' });
  }
  const note = String((req.body || {}).notes || '').trim();
  if (note.length < 3) return res.status(400).json({ error: 'Describe what information is needed.' });
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    if (String(existing.destinationSchoolId) !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'Only the receiving school can request information.' });
    }
    const who = actor(req);
    const now = new Date();
    const transfer = await TransferRequest.findOneAndUpdate(
      {
        _id: existing._id, destinationSchoolId: req.session.school_id,
        status: 'released', processing: { $ne: true }, acceptedAt: null
      },
      {
        $set: { status: 'info_requested' },
        $push: {
          infoRequests: {
            note,
            requestedBy: who.id,
            requestedByName: who.name,
            requestedAt: now
          },
          events: {
            type: 'info_requested',
            at: now,
            byId: who.id,
            byName: who.name,
            byRole: who.role,
            schoolId: existing.destinationSchoolId,
            schoolName: existing.destinationSchoolName || '',
            note,
            fromStatus: 'released',
            toStatus: 'info_requested'
          }
        }
      },
      { returnDocument: 'after' }
    );
    if (!transfer) {
      return res.status(409).json({ error: 'This request is no longer awaiting the receiving school.', code: 'invalid_state' });
    }
    await notifyRoles(transfer.sourceSchoolId, ['registrar', 'admin'], {
      title: 'Transfer information requested',
      content: `${transfer.destinationSchoolName || 'The receiving school'} needs more information about ${transfer.studentName}: ${note} ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    await logAudit({
      schoolId: transfer.sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_info_requested',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference, note }
    });
    res.json({ transfer: transferForClient(transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/respond-info — the source answers the receiver's question. This
// returns the transfer to `released`; it never releases or accepts anything.
// ---------------------------------------------------------------------------
router.post('/:id/respond-info', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  const note = String((req.body || {}).notes || '').trim();
  if (note.length < 3) return res.status(400).json({ error: 'Enter the information requested by the receiving school.' });
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    if (String(existing.sourceSchoolId) !== String(req.session.school_id)) {
      return res.status(403).json({ error: 'Only the sending school can answer this request.' });
    }
    const who = actor(req);
    const now = new Date();
    const pendingInfo = [...existing.infoRequests].reverse().find((r) => !r.respondedAt);
    if (!pendingInfo) return res.status(409).json({ error: 'There is no open information request.', code: 'invalid_state' });
    pendingInfo.response = note;
    pendingInfo.respondedBy = who.id;
    pendingInfo.respondedByName = who.name;
    pendingInfo.respondedAt = now;

    const transfer = await TransferRequest.findOneAndUpdate(
      { _id: existing._id, sourceSchoolId: req.session.school_id, status: 'info_requested' },
      {
        $set: { infoRequests: existing.infoRequests, status: 'released' },
        $push: {
          events: {
            type: 'info_provided',
            at: now,
            byId: who.id,
            byName: who.name,
            byRole: who.role,
            schoolId: existing.sourceSchoolId,
            schoolName: existing.sourceSchoolName || '',
            note,
            fromStatus: 'info_requested',
            toStatus: 'released'
          }
        }
      },
      { returnDocument: 'after' }
    );
    if (!transfer) {
      return res.status(409).json({ error: 'This information request is already resolved.', code: 'invalid_state' });
    }
    await notifyRoles(transfer.destinationSchoolId, ['registrar', 'admin'], {
      title: 'Transfer information provided',
      content: `${transfer.sourceSchoolName || 'The sending school'} answered the information request for ${transfer.studentName}. Review the transfer again. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    await logAudit({
      schoolId: transfer.sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_info_provided',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference, note }
    });
    res.json({ transfer: transferForClient(transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// POST /:id/cancel — withdraw a request before a decision. The record and every
// earlier decision stay; cancellation is another audited event.
// ---------------------------------------------------------------------------
router.post('/:id/cancel', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  const reason = String((req.body || {}).reason || '').trim();
  if (reason.length < 3) return res.status(400).json({ error: 'A cancellation reason is required.' });
  try {
    const existing = await TransferRequest.findById(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Transfer request not found.' });
    const side = sideOf(req, existing);
    if (side !== 'source') {
      return res.status(403).json({ error: 'Only the sending school can cancel this transfer.' });
    }
    const director = isDirector(req.session);
    const registrar = isRegistrar(req.session);
    if (!director && !(registrar && existing.status === 'pending')) {
      return res.status(403).json({ error: 'Only the director can cancel a transfer after it has been released.' });
    }
    if (!['pending', 'released', 'info_requested'].includes(existing.status)) {
      return res.status(409).json({ error: 'This transfer can no longer be cancelled.', code: 'invalid_state' });
    }
    if (existing.processing) {
      return res.status(409).json({
        error: 'The receiving school is currently updating enrollment. Wait for that attempt to finish before cancelling.',
        code: 'processing'
      });
    }
    if (existing.acceptedAt) {
      return res.status(409).json({
        error: 'Acceptance has already started. The receiving school must finish or retry the enrollment update.',
        code: 'acceptance_started'
      });
    }

    const who = actor(req);
    const now = new Date();
    const transfer = await TransferRequest.findOneAndUpdate(
      { _id: existing._id, sourceSchoolId: req.session.school_id, status: existing.status, processing: { $ne: true }, acceptedAt: null },
      {
        $set: {
          status: 'cancelled',
          cancelledBy: who.id,
          cancelledByName: who.name,
          cancelReason: reason.slice(0, 500),
          cancelledAt: now
        },
        $push: {
          events: {
            type: 'cancelled',
            at: now,
            byId: who.id,
            byName: who.name,
            byRole: who.role,
            schoolId: existing.sourceSchoolId,
            schoolName: existing.sourceSchoolName || '',
            note: reason,
            fromStatus: existing.status,
            toStatus: 'cancelled'
          }
        }
      },
      { returnDocument: 'after' }
    );
    if (!transfer) {
      return res.status(409).json({ error: 'This transfer changed while you were cancelling it.', code: 'invalid_state' });
    }

    const targets = new Set(['admin', 'registrar']);
    await notifyRoles(transfer.sourceSchoolId, [...targets], {
      title: 'Transfer cancelled',
      content: `The transfer of ${transfer.studentName} to ${transfer.destinationSchoolName} was cancelled: ${reason}. ${transfer.reference || ''}`.trim(),
      id: transfer._id
    });
    if (existing.status !== 'pending') {
      await notifyRoles(transfer.destinationSchoolId, [...targets], {
        title: 'Incoming transfer cancelled',
        content: `${transfer.sourceSchoolName || 'The sending school'} cancelled the pending transfer of ${transfer.studentName}. ${transfer.reference || ''}`.trim(),
        id: transfer._id
      });
    }
    await logAudit({
      schoolId: transfer.sourceSchoolId,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_cancelled',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference, reason, previousStatus: existing.status }
    });
    res.json({ transfer: transferForClient(transfer) });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Documents. Files are stored privately and only streamed back through the
// authorized download route below; metadata is the only thing the API returns.
// ---------------------------------------------------------------------------
router.post('/:id/documents', requireAdmin, TRANSFER_DOC_UPLOAD, async (req, res) => {
  if (!canManageTransfers(req)) {
    discardUploadedFile(req.file);
    return manageDenied(res);
  }
  try {
    const transfer = await TransferRequest.findById(req.params.id);
    if (!transfer) {
      discardUploadedFile(req.file);
      return res.status(404).json({ error: 'Transfer request not found.' });
    }
    const side = sideOf(req, transfer);
    if (!side) {
      discardUploadedFile(req.file);
      return res.status(404).json({ error: 'Transfer request not found.' });
    }
    if (!ACTIVE_STATUSES.includes(transfer.status)) {
      discardUploadedFile(req.file);
      return res.status(409).json({ error: 'Documents can only be added while the transfer is active.' });
    }
    if (transfer.processing) {
      discardUploadedFile(req.file);
      return res.status(409).json({
        error: 'Enrollment is being updated. Wait for that attempt to finish before changing documents.',
        code: 'processing'
      });
    }
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'No file uploaded.' });
    const category = String((req.body || {}).category || 'supporting').trim();
    if (!TRANSFER_DOC_CATEGORIES.has(category)) {
      discardUploadedFile(file);
      return res.status(400).json({ error: 'Document category is not recognised.' });
    }
    const who = actor(req);
    const document = {
      fileName: file.originalname,
      filePath: `/uploads/transfers/${file.filename}`,
      mimeType: file.mimetype || '',
      sizeBytes: file.size || 0,
      category,
      uploadedBy: who.id,
      uploadedByName: who.name,
      uploadedAt: new Date()
    };
    transfer.documents.push(document);
    pushEvent(transfer, {
      type: 'document_uploaded',
      byId: who.id,
      byName: who.name,
      byRole: who.role,
      schoolId: req.session.school_id,
      schoolName: side === 'source' ? transfer.sourceSchoolName : transfer.destinationSchoolName,
      note: `${file.originalname} (${category})`
    });
    await transfer.save();
    const saved = transfer.documents[transfer.documents.length - 1];
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_document',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference, name: document.fileName, category }
    });
    res.status(201).json({
      document: {
        _id: saved._id,
        fileName: saved.fileName,
        mimeType: saved.mimeType,
        sizeBytes: saved.sizeBytes,
        category: saved.category,
        uploadedBy: saved.uploadedBy,
        uploadedByName: saved.uploadedByName,
        uploadedAt: saved.uploadedAt,
        downloadUrl: `/transfer/${transfer._id}/documents/${saved._id}/download`,
        canDelete: true
      }
    });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.get('/:id/documents/:docId/download', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const transfer = await TransferRequest.findById(req.params.id);
    if (!transfer) return res.status(404).json({ error: 'Transfer request not found.' });
    if (!sideOf(req, transfer)) return res.status(404).json({ error: 'Transfer request not found.' });
    const doc = transfer.documents.id(req.params.docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    const absolute = path.resolve(__dirname, '..', '..', doc.filePath.replace(/^\/?uploads\//, 'uploads/'));
    if (!absolute.startsWith(DOCS_ROOT + path.sep) || !fs.existsSync(absolute)) {
      return res.status(404).json({ error: 'Document file is no longer available.' });
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.download(absolute, doc.fileName || 'transfer-document');
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.delete('/:id/documents/:docId', requireAdmin, async (req, res) => {
  if (!canManageTransfers(req)) return manageDenied(res);
  try {
    const transfer = await TransferRequest.findById(req.params.id);
    if (!transfer) return res.status(404).json({ error: 'Transfer request not found.' });
    const side = sideOf(req, transfer);
    if (!side) return res.status(404).json({ error: 'Transfer request not found.' });
    if (side !== 'source') {
      return res.status(403).json({ error: 'Only the sending school can remove a transfer document.' });
    }
    if (!ACTIVE_STATUSES.includes(transfer.status)) {
      return res.status(409).json({ error: 'Documents are retained after a transfer is decided.' });
    }
    if (transfer.processing) {
      return res.status(409).json({
        error: 'Enrollment is being updated. Wait for that attempt to finish before changing documents.',
        code: 'processing'
      });
    }
    const doc = transfer.documents.id(req.params.docId);
    if (!doc) return res.status(404).json({ error: 'Document not found.' });
    const who = actor(req);
    if (!isDirector(req.session) && String(doc.uploadedBy) !== who.id) {
      return res.status(403).json({ error: 'You can only remove documents you uploaded.' });
    }
    transfer.documents.pull(doc._id);
    pushEvent(transfer, {
      type: 'document_removed',
      byId: who.id,
      byName: who.name,
      byRole: who.role,
      schoolId: transfer.sourceSchoolId,
      schoolName: transfer.sourceSchoolName || '',
      note: doc.fileName
    });
    await transfer.save();
    try {
      const absolute = path.resolve(__dirname, '..', '..', doc.filePath.replace(/^\/?uploads\//, 'uploads/'));
      if (absolute.startsWith(DOCS_ROOT + path.sep)) fs.unlinkSync(absolute);
    } catch { /* file already gone */ }
    await logAudit({
      schoolId: req.session.school_id,
      actorType: 'admin',
      actorId: who.id,
      action: 'student_transfer_document_delete',
      targetType: 'student',
      targetId: transfer.studentId,
      details: { transferId: String(transfer._id), reference: transfer.reference, name: doc.fileName }
    });
    res.json({ ok: true });
  } catch (err) {
    console.error('[transfer.js]', req.method, req.originalUrl, err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
