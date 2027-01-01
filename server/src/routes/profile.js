const express = require('express');
const router = express.Router();
const { Admin, SuperAdmin, Student, Parent } = require('../models');
const { getToken, verifyToken } = require('../middleware/auth');
const { logAudit } = require('../services/audit');
const { notifyAdminRoles } = require('../ws');
const { CATEGORIES, preferencesFor, savePreferences } = require('../services/notify');
const { PHOTO_MB, MB_TO_BYTES } = require('../utils/uploadLimits');

// One Profile page per portal shares these three routes, so the auth check
// accepts any signed-in session the same way GET /auth/me decodes the token,
// instead of being hard-wired to one portal's middleware.
async function loadAccount(req, res) {
  const token = getToken(req);
  const payload = token ? verifyToken(token) : null;
  if (!payload || !payload.portal) {
    res.status(401).json({ error: 'Sign in to manage your profile.' });
    return null;
  }
  try {
    if (payload.portal === 'admin') {
      const doc = await Admin.findOne({ _id: payload.admin_id, schoolId: payload.school_id });
      if (!doc) { res.status(404).json({ error: 'Account not found.' }); return null; }
      return { portal: 'admin', doc, schoolId: doc.schoolId, actorType: 'admin', actorId: String(doc._id) };
    }
    if (payload.portal === 'student') {
      const doc = await Student.findOne({ schoolId: payload.school_id, studentId: payload.student_id });
      if (!doc) { res.status(404).json({ error: 'Account not found.' }); return null; }
      return { portal: 'student', doc, schoolId: doc.schoolId, actorType: 'student', actorId: doc.studentId };
    }
    if (payload.portal === 'parent') {
      const doc = await Parent.findOne({ schoolId: payload.school_id, username: payload.username });
      if (!doc) { res.status(404).json({ error: 'Account not found.' }); return null; }
      return { portal: 'parent', doc, schoolId: doc.schoolId, actorType: 'parent', actorId: doc.username };
    }
    if (payload.portal === 'superadmin') {
      const doc = await SuperAdmin.findOne({ _id: payload.super_admin_id });
      if (!doc) { res.status(404).json({ error: 'Account not found.' }); return null; }
      return { portal: 'superadmin', doc, schoolId: null, actorType: 'superadmin', actorId: String(doc._id) };
    }
  } catch (err) {
    console.error('[profile] load failed:', err.message);
    res.status(500).json({ error: 'Server error' });
    return null;
  }
  res.status(400).json({ error: 'Unknown session type.' });
  return null;
}

function profileBody(account) {
  const { portal, doc } = account;
  const base = { portal, username: doc.username, profileImage: doc.profileImage || '' };
  if (portal === 'student') {
    return { ...base, firstName: doc.firstName, lastName: doc.lastName, studentId: doc.studentId, grade: doc.grade, section: doc.section, role: 'student' };
  }
  if (portal === 'superadmin') return { ...base, fullName: doc.fullName || '', role: 'superadmin' };
  if (portal === 'parent') {
    return {
      ...base,
      fullName: doc.fullName || '',
      role: 'parent',
      email: doc.email || '',
      phone: doc.phone || '',
      address: doc.address || '',
      dateOfBirth: doc.dateOfBirth || null,
      emergencyContacts: doc.emergencyContacts || []
    };
  }
  // Staff carry the same contact fields on their Admin document, so the Profile
  // page and the staff screen see the same picture of the person.
  return {
    ...base,
    fullName: doc.fullName || '',
    role: doc.role,
    email: doc.email || '',
    phone: doc.phone || '',
    address: doc.address || '',
    dateOfBirth: doc.dateOfBirth || null,
    emergencyContacts: doc.emergencyContacts || []
  };
}

// Who gets told when this account changes its own profile: the body the role
// belongs to. Teachers answer to the academic office and the director; other
// staff answer to the director; a student belongs to the academic office; a
// family account belongs to the school leadership. A director belongs to the
// platform owner, who reads the audit trail instead of an in-school bell.
function audienceFor(account) {
  if (account.portal === 'student') return ['academics', 'admin'];
  if (account.portal === 'parent') return ['admin'];
  if (account.portal !== 'admin') return [];
  const role = account.doc.role;
  if (role === 'admin' || role === 'director') return [];
  if (role === 'homeroom_teacher' || role === 'subject_teacher') return ['academics', 'admin'];
  return ['admin'];
}

async function reportChange(account, changed, summary) {
  await logAudit({
    schoolId: account.schoolId || null,
    actorType: account.actorType,
    actorId: account.actorId,
    action: 'profile_update',
    targetType: 'profile',
    targetId: account.actorId,
    details: { fields: changed, summary }
  });
  const roles = audienceFor(account);
  if (!roles.length) return;
  await notifyAdminRoles(account.schoolId, roles,
    { type: 'system', message: summary },
    { title: 'Profile updated', content: summary, link: '' });
}

const PHOTO_RE = /^data:image\/(jpeg|jpg|png|webp);base64,/;

router.get('/', async (req, res) => {
  const account = await loadAccount(req, res);
  if (!account) return;
  res.json({ profile: profileBody(account) });
});

// The role is never read from the body. Staff cannot edit their own role from
// the profile — role changes are the director's staff-management action and go
// through the staff endpoints, not here.
router.put('/', async (req, res) => {
  const account = await loadAccount(req, res);
  if (!account) return;
  const changed = [];
  try {
    if (account.portal === 'student') {
      const firstName = String(req.body.firstName || '').trim();
      const lastName = String(req.body.lastName || '').trim();
      if (firstName.length < 1 || firstName.length > 50) return res.status(400).json({ error: 'First name must be 1-50 characters.' });
      if (lastName.length < 1 || lastName.length > 50) return res.status(400).json({ error: 'Last name must be 1-50 characters.' });
      if (firstName !== account.doc.firstName) changed.push('first name');
      if (lastName !== account.doc.lastName) changed.push('last name');
      if (!changed.length) return res.json({ profile: profileBody(account) });
      account.doc.firstName = firstName;
      account.doc.lastName = lastName;
    } else {
      const fullName = String(req.body.fullName || '').trim();
      if (fullName.length < 2 || fullName.length > 80) return res.status(400).json({ error: 'Name must be 2-80 characters.' });
      if (fullName !== (account.doc.fullName || '')) {
        changed.push('display name');
        account.doc.fullName = fullName;
      }

      // Contact and personal fields are staff-only additions; the portal check
      // above already proves this is an admin session. Values only land when the
      // body actually carries them, so a partial save cannot erase blanks.
      if (req.body.email !== undefined && req.body.email !== (account.doc.email || '')) {
        changed.push('email');
        account.doc.email = String(req.body.email || '').trim();
      }
      if (req.body.phone !== undefined && String(req.body.phone || '') !== (account.doc.phone || '')) {
        changed.push('phone');
        account.doc.phone = String(req.body.phone || '').trim();
      }
      if (req.body.address !== undefined && String(req.body.address || '') !== (account.doc.address || '')) {
        changed.push('address');
        account.doc.address = String(req.body.address || '').trim();
      }
      if (req.body.dateOfBirth !== undefined) {
        const dob = req.body.dateOfBirth ? new Date(req.body.dateOfBirth) : null;
        if (req.body.dateOfBirth && Number.isNaN(dob.getTime())) {
          return res.status(400).json({ error: 'Date of birth is not a valid date.' });
        }
        if (String((account.doc.dateOfBirth && account.doc.dateOfBirth.toISOString()) || '') !== String((dob && dob.toISOString()) || '')) {
          changed.push('date of birth');
          account.doc.dateOfBirth = dob;
        }
      }
      if (req.body.emergencyContacts !== undefined) {
        const incoming = Array.isArray(req.body.emergencyContacts)
          ? req.body.emergencyContacts.filter((c) => c && typeof c === 'object' && String(c.name || '').trim())
          : [];
        const current = (account.doc.emergencyContacts || []).map((c) => ({
          name: String(c.name || '').trim(),
          relation: String(c.relation || '').trim(),
          phone: String(c.phone || '').trim(),
          isPrimary: !!c.isPrimary
        }));
        const clean = incoming.map((c) => ({
          name: String(c.name || '').trim(),
          relation: String(c.relation || '').trim(),
          phone: String(c.phone || '').trim(),
          isPrimary: !!c.isPrimary
        }));
        if (JSON.stringify(clean) !== JSON.stringify(current)) {
          changed.push('emergency contacts');
          account.doc.emergencyContacts = clean;
        }
      }
    }
    await account.doc.save();
    if (!changed.length) return res.json({ profile: profileBody(account) });
    const summary = `${account.doc.fullName || account.doc.firstName + ' ' + account.doc.lastName} changed their ${changed.join(' and ')}.`;
    await reportChange(account, changed, summary);
    res.json({ profile: profileBody(account) });
  } catch (err) {
    console.error('[profile] update failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/photo', async (req, res) => {
  const account = await loadAccount(req, res);
  if (!account) return;
  const image = String(req.body.image || '');
  if (image === '') {
    // Removal: the empty string clears the photo.
    if (!account.doc.profileImage) return res.json({ profile: profileBody(account) });
    account.doc.profileImage = '';
    await account.doc.save();
    const name = account.doc.fullName || `${account.doc.firstName || ''} ${account.doc.lastName || ''}`.trim();
    await reportChange(account, ['profile photo'], `${name} removed their profile photo.`);
    return res.json({ profile: profileBody(account) });
  }
  if (!PHOTO_RE.test(image)) return res.status(400).json({ error: 'Upload a JPG, PNG, or WebP image.' });
  // base64 is ~4/3 the binary size, so the encoded length stands in for a byte count.
  if (image.length > MB_TO_BYTES(PHOTO_MB) * (4 / 3)) return res.status(400).json({ error: `Image must be under ${PHOTO_MB}MB.` });
  try {
    account.doc.profileImage = image;
    await account.doc.save();
    const name = account.doc.fullName || `${account.doc.firstName || ''} ${account.doc.lastName || ''}`.trim();
    await reportChange(account, ['profile photo'], `${name} changed their profile photo.`);
    res.json({ profile: profileBody(account) });
  } catch (err) {
    console.error('[profile] photo update failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Which preference bucket an account belongs to, or null for portal types that
// have no notification centre (the platform owner reads the audit trail).
function notifyUserType(account) {
  if (account.portal === 'admin') return 'admin';
  if (account.portal === 'student') return 'student';
  if (account.portal === 'parent') return 'parent';
  return null;
}

function preferencePayload(account, prefs) {
  return { preferences: { ...prefs, email: account.doc.email || prefs.email }, categories: CATEGORIES };
}

router.get('/notifications', async (req, res) => {
  const account = await loadAccount(req, res);
  if (!account) return;
  const userType = notifyUserType(account);
  if (!userType) return res.status(400).json({ error: 'Notifications are not available for this account.' });
  try {
    const prefs = await preferencesFor(account.schoolId, userType, account.actorId);
    res.json(preferencePayload(account, prefs));
  } catch (err) {
    console.error('[profile] notification prefs load failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

router.put('/notifications', async (req, res) => {
  const account = await loadAccount(req, res);
  if (!account) return;
  const userType = notifyUserType(account);
  if (!userType) return res.status(400).json({ error: 'Notifications are not available for this account.' });
  try {
    const prefs = await savePreferences({
      schoolId: account.schoolId,
      userType,
      userId: account.actorId,
      email: account.doc.email,
      emailEnabled: req.body.emailEnabled,
      inAppEnabled: req.body.inAppEnabled,
      categories: req.body.categories
    });
    res.json(preferencePayload(account, prefs));
  } catch (err) {
    console.error('[profile] notification prefs save failed:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
