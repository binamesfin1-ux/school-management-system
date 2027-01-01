const express = require('express');
const mongoose = require('mongoose');
const QRCode = require('qrcode');

const { Student, StudentCard, School } = require('../models');
const { requireAdmin, requireStudent, requirePermission } = require('../middleware/auth');
const { PERMISSIONS } = require('../auth/permissions');
const { logAudit } = require('../services/audit');
const { makeCardCode, verifyCardCode } = require('../utils/cardCode');

const router = express.Router();

// A card is printed for roughly an academic year. Renewal re-arms the window.
const DEFAULT_CARD_VALID_MS = 30 * 24 * 60 * 60 * 1000 * 10;

function actorName(req) {
  return String(req.session.full_name || req.session.username || req.session.admin_id || '');
}

function isValidDateStr(s) {
  return typeof s === 'string' && !Number.isNaN(Date.parse(s));
}

// The card's usable status, honouring the expiry date even when nobody has run
// a transition yet: an 'active' card whose window lapsed is expired.
function effectiveStatus(card, now = new Date()) {
  if (card.status !== 'active') return card.status;
  if (card.expiresAt && card.expiresAt < now) return 'expired';
  return 'active';
}

function serializeCard(card, now = new Date()) {
  return {
    _id: card._id,
    cardCode: card.cardCode,
    status: effectiveStatus(card, now),
    kind: card.kind,
    issuedAt: card.issuedAt,
    expiresAt: card.expiresAt || null,
    issuedBy: card.issuedBy,
    reason: card.reason,
    previousCode: card.previousCode,
    history: (card.history || []).map((h) => ({
      event: h.event, at: h.at, by: h.by, reason: h.reason
    }))
  };
}

function serializeStudent(s) {
  return {
    studentId: s.studentId,
    name: `${s.firstName} ${s.lastName}`.trim(),
    firstName: s.firstName,
    lastName: s.lastName,
    grade: s.grade,
    section: s.section,
    stream: s.stream,
    photo: s.profileImage || ''
  };
}

async function resolveStudent(req, res) {
  const student = await Student.findOne({ schoolId: req.session.school_id, studentId: req.params.studentId });
  if (!student) {
    res.status(404).json({ error: 'Student not found in this school' });
    return null;
  }
  return student;
}

async function resolveCard(req, res) {
  const { cardId } = req.params;
  if (!mongoose.isValidObjectId(cardId)) {
    res.status(400).json({ error: 'Invalid card id' });
    return null;
  }
  const card = await StudentCard.findOne({ _id: cardId, schoolId: req.session.school_id });
  if (!card) {
    res.status(404).json({ error: 'Card not found in this school' });
    return null;
  }
  return card;
}

function parseExpiry(req, res) {
  const raw = req.body && req.body.expiresAt;
  if (raw === undefined || raw === null || raw === '') return null;
  if (!isValidDateStr(raw)) {
    res.status(400).json({ error: 'expiresAt must be a valid date' });
    return undefined;
  }
  return new Date(raw);
}

// ---------------------------------------------------------------------------
// Batch roster: every student in a grade/section joined with their current
// card (or the absence of one), ready for the printing/manage screen.
// ---------------------------------------------------------------------------
router.get('/roster', requireAdmin, requirePermission(PERMISSIONS.CARDS_VIEW), async (req, res) => {
  try {
    const filter = { schoolId: req.session.school_id };
    if (req.query.grade) filter.grade = Number(req.query.grade);
    if (req.query.section) filter.section = req.query.section;
    const limit = Math.min(500, Math.max(1, Number(req.query.limit) || 300));

    const students = await Student.find(filter)
      .sort({ grade: 1, section: 1, firstName: 1 })
      .limit(limit);

    const now = new Date();
    const cards = await StudentCard.find({
      schoolId: req.session.school_id,
      studentId: { $in: students.map((s) => s.studentId) }
    }).sort({ createdAt: -1 });

    const byStudent = new Map();
    for (const card of cards) {
      const list = byStudent.get(card.studentId) || [];
      list.push(serializeCard(card, now));
      byStudent.set(card.studentId, list);
    }

    const withStatus = req.query.withStatus || 'all';
    const wantsNoCard = withStatus === 'no-card';

    const school = await School.findById(req.session.school_id).select('name').lean();

    const rows = await Promise.all(students
      .map((s) => {
        const versions = byStudent.get(s.studentId) || [];
        const current = versions.find((c) => c.status === 'active') || null;
        return { ...serializeStudent(s), card: current, cards: versions };
      })
      .filter((r) => {
        if (withStatus === 'all' || wantsNoCard) return wantsNoCard ? !r.card : true;
        if (withStatus === 'no-card') return true;
        return r.card && r.card.status === withStatus;
      })
      // The printed QR encodes the student's ID number, so a meal-station or
      // gate scan resolves the student directly with no lookup table in the
      // code. Rendered as an SVG the client print sheet can drop in as-is.
      .map(async (r) => ({
        ...r,
        qr: r.studentId
          ? await QRCode.toString(String(r.studentId), { type: 'svg', margin: 1, width: 240 })
          : null
      })));

    res.json({ date: now.toISOString(), count: rows.length, schoolName: school ? school.name : '', cards: rows });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// A student printing their own card from the profile screen. The QR holds the
// student's ID number, so it scans at the meal station exactly like a
// registrar-issued one; the response also carries their current card (or its
// absence) so the printout can show validity.
router.get('/me', requireStudent, async (req, res) => {
  try {
    const now = new Date();
    const student = req.student;
    const school = await School.findById(req.session.school_id).select('name').lean();
    const card = await StudentCard.findOne({
      schoolId: req.session.school_id, studentId: student.studentId
    }).sort({ createdAt: -1 }).lean();
    const qr = await QRCode.toString(String(student.studentId), { type: 'svg', margin: 1, width: 240 });

    res.json({
      schoolName: school && school.name ? school.name : '',
      student: serializeStudent(student),
      card: card ? serializeCard(card, now) : null,
      qr
    });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Issue / renew / replace / revoke
// ---------------------------------------------------------------------------

// First card for a student. Refused when one is already live.
router.post('/students/:studentId/issue', requireAdmin, requirePermission(PERMISSIONS.CARDS_ISSUE), async (req, res) => {
  try {
    const student = await resolveStudent(req, res);
    if (!student) return;
    const now = new Date();
    const expiry = parseExpiry(req, res);
    if (expiry === undefined) return;

    const existing = await StudentCard.findOne({
      schoolId: req.session.school_id, studentId: student.studentId, status: 'active'
    });
    if (existing) {
      return res.status(409).json({
        error: 'This student already has an active card. Renew or replace it instead.'
      });
    }

    const card = new StudentCard({
      schoolId: req.session.school_id,
      studentId: student.studentId,
      cardCode: makeCardCode(req.session.school_id, student.studentId, now),
      status: 'active',
      kind: 'original',
      issuedAt: now,
      expiresAt: expiry || new Date(now.getTime() + DEFAULT_CARD_VALID_MS),
      issuedBy: actorName(req),
      reason: (req.body && req.body.reason) || 'First issue',
      history: [{
        event: 'issued',
        at: now,
        by: actorName(req),
        reason: (req.body && req.body.reason) || 'First issue'
      }]
    });

    try {
      await card.save();
    } catch (err) {
      if (err && err.code === 11000) {
        return res.status(409).json({ error: 'This student already has an active card.' });
      }
      throw err;
    }

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'card_issued', targetType: 'student', targetId: student.studentId,
      details: {
        name: `${student.firstName} ${student.lastName}`,
        cardId: card._id, expiresAt: card.expiresAt
      }
    });

    res.status(201).json({ card: serializeCard(card, new Date()), student: serializeStudent(student) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Extend the validity of the student's live card (same physical card).
router.post('/students/:studentId/renew', requireAdmin, requirePermission(PERMISSIONS.CARDS_RENEW), async (req, res) => {
  try {
    const student = await resolveStudent(req, res);
    if (!student) return;
    const now = new Date();
    const expiry = parseExpiry(req, res);
    if (expiry === undefined) return;

    const card = await StudentCard.findOne({
      schoolId: req.session.school_id, studentId: student.studentId, status: 'active'
    });
    if (!card) {
      return res.status(409).json({ error: 'No active card to renew. Issue one first.' });
    }

    const reason = (req.body && req.body.reason) || 'Renewed';
    card.expiresAt = expiry || new Date(now.getTime() + DEFAULT_CARD_VALID_MS);
    card.status = 'active';
    card.kind = 'renewal';
    card.issuedBy = actorName(req);
    card.reason = reason;
    card.updatedAt = now;
    card.history.push({ event: 'renewed', at: now, by: actorName(req), reason });
    await card.save();

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'card_renewed', targetType: 'student', targetId: student.studentId,
      details: {
        name: `${student.firstName} ${student.lastName}`,
        cardId: card._id, expiresAt: card.expiresAt
      }
    });

    res.json({ card: serializeCard(card, now), student: serializeStudent(student) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Lost or damaged: retire the old card and print a fresh one. The old code
// stops resolving immediately. The old row is always retired before the new one
// is inserted, because the school+student pair may have only one active row.
router.post('/cards/:cardId/replace', requireAdmin, requirePermission(PERMISSIONS.CARDS_RENEW), async (req, res) => {
  try {
    const card = await resolveCard(req, res);
    if (!card) return;
    const reason = (req.body && req.body.reason) || 'Replaced';
    const now = new Date();

    if (card.status === 'revoked') {
      return res.status(400).json({ error: 'A revoked card cannot be replaced. Issue a new card instead.' });
    }

    const student = await Student.findOne({ schoolId: req.session.school_id, studentId: card.studentId });
    if (!student) return res.status(404).json({ error: 'Student not found in this school' });

    const wasActive = card.status === 'active';
    let sourceCard = card;
    if (wasActive) {
      // Flip the old card to revoked atomically. Two registrars replacing the
      // same live card then race on this single update: one wins, the other
      // sees null and is turned away instead of issuing a duplicate.
      const revoked = await StudentCard.findOneAndUpdate(
        { _id: card._id, schoolId: req.session.school_id, status: 'active' },
        {
          $set: { status: 'revoked', reason, updatedAt: now },
          $push: { history: { event: 'replaced', at: now, by: actorName(req), reason } }
        },
        { returnDocument: 'after' }
      );
      if (!revoked) return res.status(409).json({ error: 'This card was just replaced. Refresh and try again.' });
      sourceCard = revoked;
    } else {
      // Already expired: nothing to retire, just record the supersession.
      card.reason = reason;
      card.updatedAt = now;
      card.history.push({ event: 'replaced', at: now, by: actorName(req), reason });
      await card.save();
    }

    const replacement = new StudentCard({
      schoolId: req.session.school_id,
      studentId: sourceCard.studentId,
      cardCode: makeCardCode(req.session.school_id, sourceCard.studentId, now),
      status: 'active',
      kind: 'replacement',
      issuedAt: now,
      // A replacement inherits what is left of the old window when the old card
      // was still live; an already-expired card earns a full fresh window.
      expiresAt: sourceCard.expiresAt && sourceCard.expiresAt > now
        ? sourceCard.expiresAt
        : new Date(now.getTime() + DEFAULT_CARD_VALID_MS),
      issuedBy: actorName(req),
      reason,
      previousCode: sourceCard.cardCode,
      history: [{ event: 'issued', at: now, by: actorName(req), reason }]
    });
    try {
      await replacement.save();
    } catch (err) {
      // The new card could not be written (e.g. a live card already exists).
      // Put the old card back so the student is never left without one.
      if (wasActive) {
        await StudentCard.updateOne({ _id: sourceCard._id, status: 'revoked' }, { $set: { status: 'active' } });
      }
      if (err && err.code === 11000) {
        return res.status(409).json({ error: 'This student already has an active card.' });
      }
      throw err;
    }

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'card_replaced', targetType: 'student', targetId: student.studentId,
      details: {
        name: `${student.firstName} ${student.lastName}`,
        oldCardId: sourceCard._id, newCardId: replacement._id, reason
      }
    });

    res.json({ card: serializeCard(replacement, now), student: serializeStudent(student) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Permanent withdrawal without a replacement (graduation, withdrawal, expelled).
router.post('/cards/:cardId/revoke', requireAdmin, requirePermission(PERMISSIONS.CARDS_REVOKE), async (req, res) => {
  try {
    const card = await resolveCard(req, res);
    if (!card) return;
    const reason = (req.body && req.body.reason) || '';
    if (!reason.trim()) {
      return res.status(400).json({ error: 'A reason is required to revoke a card.' });
    }
    const now = new Date();

    if (card.status !== 'active') {
      return res.status(400).json({ error: `This card is already ${card.status}.` });
    }

    card.status = 'revoked';
    card.reason = reason;
    card.updatedAt = now;
    card.history.push({ event: 'revoked', at: now, by: actorName(req), reason });
    await card.save();

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'card_revoked', targetType: 'student', targetId: card.studentId,
      details: { cardId: card._id, reason }
    });

    res.json({ card: serializeCard(card, now) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// History + verification
// ---------------------------------------------------------------------------

router.get('/students/:studentId/cards', requireAdmin, requirePermission(PERMISSIONS.CARDS_VIEW), async (req, res) => {
  try {
    const student = await resolveStudent(req, res);
    if (!student) return;
    const now = new Date();
    const cards = await StudentCard.find({
      schoolId: req.session.school_id, studentId: student.studentId
    }).sort({ createdAt: -1 });
    res.json({ student: serializeStudent(student), cards: cards.map((c) => serializeCard(c, now)) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// A scanner (or a "check this card" field) proves a card was really issued
// here and is still live. Printed cards carry the student's ID number, while
// older cards and typed codes carry a signed token — try the HMAC signature
// first, then fall back to looking the value up as a student ID.
router.post('/verify', requireAdmin, requirePermission(PERMISSIONS.CARDS_VIEW), async (req, res) => {
  try {
    const code = String((req.body && req.body.code) || '').trim();
    if (!code) return res.status(400).json({ error: 'A card code is required.' });

    const now = new Date();
    const schoolId = req.session.school_id;

    let card = null;
    let student = null;
    const check = verifyCardCode(code, schoolId);
    if (check.ok) {
      card = await StudentCard.findOne({ schoolId, cardCode: code });
      if (card) student = await Student.findOne({ schoolId, studentId: card.studentId });
    } else if (code.startsWith('v1.')) {
      // Token-shaped but fails the signature — a tampered or foreign card.
      return res.json({ valid: false, reason: 'invalid' });
    } else {
      student = await Student.findOne({ schoolId, studentId: code.toUpperCase() });
      if (student) {
        card = await StudentCard.findOne({ schoolId, studentId: student.studentId }).sort({ createdAt: -1 });
      }
    }

    if (!card || !student) return res.json({ valid: false, reason: 'unknown' });

    const status = effectiveStatus(card, now);
    if (status !== 'active') {
      return res.json({ valid: false, reason: status });
    }

    await logAudit({
      schoolId: req.session.school_id, actorType: 'admin', actorId: req.session.admin_id,
      action: 'card_verified', targetType: 'student', targetId: student.studentId,
      details: { name: `${student.firstName} ${student.lastName}`, cardId: card._id }
    });

    res.json({ valid: true, card: serializeCard(card, now), student: serializeStudent(student) });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;