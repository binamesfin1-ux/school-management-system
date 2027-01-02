const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const { School, Admin, Student, SuperAdmin, Parent, BehaviorEvent, Registration } = require('../models');
const { signToken, requireSuperAdmin } = require('../middleware/auth');
const { requireStudentActive, requireParent, getToken, verifyToken } = require('../middleware/auth');
const { generateWsToken } = require('../utils/tokens');
const { authCookieOptions } = require('../config/cookies');
// These must be the configured limiters, not the factory. Importing the factory
// by default meant every route silently fell back to a fresh per-path limiter.
const { loginLimiter, passwordChangeLimiter } = require('../middleware/rateLimit');

// If the student has an exam currently in progress, return its exam id so the
// client can take them straight back to the exam after login (e.g. after a
// power failure mid-exam). Returns null when there is none.
async function getResumeExamId(schoolId, studentId) {
  try {
    const { ExamSession } = require('../models');
    const session = await ExamSession.findOne({ schoolId, studentId, status: 'in_progress' }).sort({ startTime: -1 });
    if (!session) return null;
    return String(session.examId);
  } catch  {
    return null;
  }
}

function setTokenCookie(res, token) {
  res.cookie('token', token, {
    ...authCookieOptions(process.env, res.req),
    maxAge: 7 * 24 * 60 * 60 * 1000
  });
}

// Must mirror setTokenCookie exactly or the browser will not remove the cookie.
function clearTokenCookie(res) {
  res.clearCookie('token', authCookieOptions(process.env, res.req));
}

// Where a staff account lands after signing in. The role is stored on the Admin
// document, so promoting someone to registrar (or moving them between teacher
// and home-room teacher) changes their landing page with no other change: the
// same credentials simply open a different workspace.
function staffLandingFor(role) {
  switch (role) {
    case 'registrar': return '/registrar';        // admissions office
    case 'academics': return '/academics';        // academic coordinator
    case 'cafeteria_manager': return '/cafeteria'; // meal station
    case 'homeroom_teacher': return '/teacher';   // teaching workspace
    case 'subject_teacher': return '/teacher';
    default: return '/admin/dashboard';           // director
  }
}

// The capability list a staff account actually holds: the role's permissions
// plus anything its staff category grants (StaffCategory.permissions, set by
// the director). Returned at login and on session restore so the client hides
// exactly what the API refuses -- middleware/auth.js `requirePermission` applies
// the same category grant on the server side.
async function permissionsForStaff(admin) {
  const { permissionsFor } = require('../auth/permissions');
  const base = permissionsFor({
    role: (admin && admin.role) || '',
    higherExamCreator: !!(admin && admin.higherExamCreator)
  });
  if (!admin || !admin.categoryId) return base;
  try {
    const { StaffCategory } = require('../models');
    // School-scoped on purpose: a category belongs to one school, and a stale or
    // crafted categoryId must never pull another school's grants into this
    // account's session.
    const category = await StaffCategory.findOne({
      _id: admin.categoryId,
      schoolId: admin.schoolId
    }).select('permissions').lean();
    const extra = (category && Array.isArray(category.permissions)) ? category.permissions : [];
    if (!extra.length) return base;
    return [...new Set([...base, ...extra])];
  } catch {
    return base;
  }
}

// NOTE: there is deliberately no passwordless student login. The legacy
// `POST /student/login` endpoint authenticated on school + studentId + first and
// last name alone, so anyone who knew a student's ID and name could take over
// the account and bypass every password policy. Students now authenticate
// through the unified `POST /login` with a real bcrypt password.

router.post('/admin/login', loginLimiter, async (req, res) => {
  try {
    const { schoolId, username, password } = req.body;
    if (!schoolId || !username || !password) {
      return res.status(400).json({ error: 'All fields are required.' });
    }
    // Reject non-strings: an object like { $gt: '' } is truthy and would reach
    // the query as a Mongoose operator (NoSQL injection).
    if (typeof schoolId !== 'string' || typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Invalid Credentials.' });
    }

    const admin = await Admin.findOne({ schoolId, username });
    if (!admin) return res.status(400).json({ error: 'Invalid Credentials.' });

    const valid = await bcrypt.compare(password, admin.passwordHash);
    if (!valid) return res.status(400).json({ error: 'Invalid Credentials.' });

    const schoolForGate = await School.findById(schoolId);
    if (schoolForGate && schoolForGate.suspended) {
      return res.status(403).json({
        schoolSuspended: true,
        reason: schoolForGate.suspensionReason || 'This school is currently suspended. Please contact your administrator.'
      });
    }

    admin.isOnline = true;
    admin.lastSeen = new Date();
    await admin.save();

    const token = signToken({
      portal: 'admin',
      school_id: schoolId,
      admin_id: admin._id,
      username: admin.username,
      full_name: admin.fullName,
      role: admin.role,
      homeroom_grade: admin.homeroomGrade,
      homeroom_section: admin.homeroomSection,
      higher_exam_creator: admin.higherExamCreator === true
    });

    setTokenCookie(res, token);

    res.json({
      login: true,
      token,
      admin: {
        school_id: schoolId,
        admin_id: admin._id,
        full_name: admin.fullName,
        role: admin.role,
        homeroom_grade: admin.homeroomGrade,
        homeroom_section: admin.homeroomSection,
        higher_exam_creator: admin.higherExamCreator === true,
        permissions: await permissionsForStaff(admin)
      },
        redirect: staffLandingFor(admin.role)
      });
    } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/superadmin/login', loginLimiter, async (req, res) => {
  try {
    const { username, password } = req.body;
    if (!username || !password) return res.status(400).json({ error: 'All fields are required.' });
    // Reject non-strings so an object cannot reach the query as a Mongoose
    // operator (NoSQL injection).
    if (typeof username !== 'string' || typeof password !== 'string') {
      return res.status(400).json({ error: 'Invalid Credentials.' });
    }

    const superAdmin = await SuperAdmin.findOne({ username });
    if (!superAdmin) return res.status(400).json({ error: 'Invalid Credentials.' });

    const valid = await bcrypt.compare(password, superAdmin.passwordHash);
    if (!valid) return res.status(400).json({ error: 'Invalid Credentials.' });

    const token = signToken({
      portal: 'superadmin',
      super_admin_id: superAdmin._id,
      username: superAdmin.username,
      must_change_password: superAdmin.mustChangePassword
    });

    setTokenCookie(res, token);

    res.json({
      login: true,
      token,
      must_change_password: superAdmin.mustChangePassword,
      redirect: superAdmin.mustChangePassword ? '/superadmin/change-password' : '/superadmin/dashboard'
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Requires an authenticated super-admin session. Previously this accepted a
// bare { username, newPassword } with no auth at all, which let any anonymous
// caller overwrite the platform owner password and clear the
// mustChangePassword flag.
router.post('/superadmin/change-password', requireSuperAdmin, passwordChangeLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword) return res.status(400).json({ error: 'New password is required.' });
    if (newPassword.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' });
    }

    // Only look up the account the session actually belongs to.
    const superAdmin = await SuperAdmin.findById(req.session.super_admin_id);
    // The session points at an account that no longer exists (rebuilt/restored
    // database, or a token carried over from another deployment). A bare
    // "Not found" here is unactionable, so report it as an expired session and
    // let the client send the owner back through login.
    if (!superAdmin) {
      return res.status(401).json({
        error: 'Your platform owner session is no longer valid. Please sign in again.'
      });
    }

    // The first-login forced change is allowed without the old password (the
    // user cannot know a password they were given). Any later change must
    // prove the current one.
    if (!superAdmin.mustChangePassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password is required.' });
      }
      if (!(await bcrypt.compare(currentPassword, superAdmin.passwordHash))) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
    }

    superAdmin.passwordHash = await bcrypt.hash(newPassword, 10);
    superAdmin.mustChangePassword = false;
    await superAdmin.save();

    // Re-issue the token so the client is not left holding the stale
    // must_change_password claim.
    const token = signToken({
      portal: 'superadmin',
      super_admin_id: superAdmin._id,
      username: superAdmin.username,
      must_change_password: false
    });
    setTokenCookie(res, token);

    res.json({ ok: true, token, redirect: '/superadmin/dashboard' });
  } catch (err) {
    console.error('[auth.js] superadmin change-password error:', err.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------- Unified role-based login ----------
// One login page: school + username + password. The server auto-detects
// whether the credentials belong to a (super)admin or a student and returns
// the correct session/redirect. Super admins use a school value of
// '__superadmin__' (or no school) — they are not school-scoped.
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { schoolId, username, password } = req.body;
    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password are required.' });
    }
    // Reject non-strings so an object cannot reach the query as a Mongoose
    // operator (NoSQL injection). schoolId may legitimately be absent or empty.
    if (typeof username !== 'string' || typeof password !== 'string'
      || (schoolId != null && typeof schoolId !== 'string')) {
      return res.status(400).json({ error: 'Invalid credentials.' });
    }

    // ---- Platform Owner (Super Admin) ----
    if (!schoolId || schoolId === '__superadmin__') {
      const sa = await SuperAdmin.findOne({ username });
      if (!sa || !(await bcrypt.compare(password, sa.passwordHash))) {
        return res.status(400).json({ error: 'Invalid credentials.' });
      }
      const token = signToken({
        portal: 'superadmin',
        super_admin_id: sa._id,
        username: sa.username,
        must_change_password: sa.mustChangePassword
      });
      setTokenCookie(res, token);
      return res.json({
        login: true, portal: 'superadmin', token,
        must_change_password: sa.mustChangePassword,
        redirect: sa.mustChangePassword ? '/superadmin/change-password' : '/superadmin/dashboard'
      });
    }

    const school = await School.findById(schoolId);
    if (!school) return res.status(400).json({ error: 'Invalid credentials.' });

    // ---- Admin / Director / Teacher ----
    const admin = await Admin.findOne({ schoolId, username });
    if (admin && (await bcrypt.compare(password, admin.passwordHash))) {
      if (school.suspended && admin.role !== 'admin') {
        // Teachers cannot use the platform while the school is suspended, but the
        // director must still log in to manage the school.
        return res.status(403).json({
          schoolSuspended: true,
          reason: school.suspensionReason || 'This school is currently suspended.'
        });
      }
      admin.isOnline = true;
      admin.lastSeen = new Date();
      await admin.save();
      const token = signToken({
        portal: 'admin', school_id: schoolId, admin_id: admin._id,
        username: admin.username, full_name: admin.fullName, role: admin.role,
        homeroom_grade: admin.homeroomGrade, homeroom_section: admin.homeroomSection,
        higher_exam_creator: admin.higherExamCreator === true
      });
      const premium = !!(school.isPremium || (school.premium && school.premium.active));
      setTokenCookie(res, token);
      return res.json({
        login: true, portal: 'admin', token,
        schoolSuspended: !!school.suspended,
        admin: {
          school_id: schoolId, admin_id: admin._id, full_name: admin.fullName,
          role: admin.role, homeroom_grade: admin.homeroomGrade, homeroom_section: admin.homeroomSection,
          higher_exam_creator: admin.higherExamCreator === true,
          is_premium: premium,
          // School branding, so the shell can render the sidebar logo on the
          // first paint instead of fetching it after mount.
          school_logo: school.logo || '',
          // Sent at login so the shell can render the right navigation on the
          // first paint, instead of fetching capabilities after the fact and
          // flashing links the account cannot use.
          permissions: await permissionsForStaff(admin)
        },
        // A suspended director still logs in, but straight into billing: the
        // rest of the workspace is blocked until the account is settled.
        redirect: school.suspended && admin.role === 'admin'
          ? '/admin/billing'
          : staffLandingFor(admin.role)
      });
    }

    // ---- Student (username = Student ID or a chosen login username) ----
    // The student ID is immutable and remains accepted forever; loginUsername is
    // only an additional sign-in alias, so changing it never re-keys marks,
    // attendance, report cards or family links.
    const student = await Student.findOne({
      schoolId,
      $or: [{ studentId: username }, { loginUsername: username }]
    });
    if (student && student.passwordHash && (await bcrypt.compare(password, student.passwordHash))) {
      if (school.suspended) {
        return res.status(403).json({
          schoolSuspended: true,
          reason: school.suspensionReason || 'This school is currently suspended. Please contact your administrator.'
        });
      }
      if (student.isSuspended) {
        return res.status(403).json({ suspended: true, reason: student.suspensionReason });
      }
      const wsToken = generateWsToken();
      student.isOnline = true;
      student.lastSeen = new Date();
      await student.save();
      await BehaviorEvent.create({
        schoolId, studentId: student.studentId, eventType: 'login',
        impactScore: 0, description: 'Student logged in'
      });
      const token = signToken({
        portal: 'student', school_id: schoolId, student_id: student.studentId,
        first_name: student.firstName, last_name: student.lastName,
        ws_token: wsToken, is_suspended: student.isSuspended,
        must_change_password: student.mustChangePassword !== false
      });
      setTokenCookie(res, token);
      const resumeExamId = await getResumeExamId(schoolId, student.studentId);
      return res.json({
        login: true, portal: 'student', token, ws_token: wsToken,
        must_change_password: student.mustChangePassword !== false,
        student: {
          school_id: schoolId, student_id: student.studentId,
          first_name: student.firstName, last_name: student.lastName,
          // School branding for the student shell's top bar.
          school_logo: school.logo || ''
        },
        resumeExamId,
        redirect: resumeExamId
          ? `/student/exam-session/${resumeExamId}`
          : (student.mustChangePassword !== false ? '/student/change-password' : '/student/dashboard')
      });
    }

    // ---- Parent (family member) ----
    const parent = await Parent.findOne({ schoolId, username });
    if (parent && (await bcrypt.compare(password, parent.passwordHash))) {
      if (school.suspended) {
        return res.status(403).json({
          schoolSuspended: true,
          reason: school.suspensionReason || 'This school is currently suspended. Please contact your administrator.'
        });
      }
      parent.isOnline = true;
      parent.lastSeen = new Date();
      await parent.save();
      const token = signToken({
        portal: 'parent', school_id: schoolId, username: parent.username,
        full_name: parent.fullName, must_change_password: parent.mustChangePassword
      });
      setTokenCookie(res, token);
      return res.json({
        login: true, portal: 'parent', token,
        must_change_password: parent.mustChangePassword,
        parent: {
          school_id: schoolId, username: parent.username, full_name: parent.fullName,
          student_ids: parent.studentIds || [],
          // School branding for the family sidebar.
          school_logo: school.logo || ''
        },
        redirect: parent.mustChangePassword ? '/parent/change-password' : '/parent/dashboard'
      });
    }

    // ---- Applicant (pending or approved registration) ----
    // The account is created when the application is submitted and is not
    // destroyed on approval: the same credentials keep working, and once the
    // application is approved they open the full student workspace.
    const applicant = await Registration.findOne({
      schoolId,
      applicantUsername: username,
      submittedAt: { $ne: null }
    });
    if (applicant && applicant.passwordHash && (await bcrypt.compare(password, applicant.passwordHash))) {
      if (school.suspended) {
        return res.status(403).json({
          schoolSuspended: true,
          reason: school.suspensionReason || 'This school is currently suspended. Please contact your administrator.'
        });
      }
      if (applicant.status === 'approved') {
        const promoted = await Student.findOne({
          schoolId,
          $or: [{ studentId: applicant.generated && applicant.generated.studentId }, { registrationId: applicant._id }]
        });
        if (promoted) {
          if (promoted.isSuspended) {
            return res.status(403).json({ suspended: true, reason: promoted.suspensionReason });
          }
          const wsToken = generateWsToken();
          promoted.isOnline = true;
          promoted.lastSeen = new Date();
          await promoted.save();
          const token = signToken({
            portal: 'student', school_id: schoolId, student_id: promoted.studentId,
            first_name: promoted.firstName, last_name: promoted.lastName,
            ws_token: wsToken, is_suspended: promoted.isSuspended,
            must_change_password: false
          });
          setTokenCookie(res, token);
          const resumeExamId = await getResumeExamId(schoolId, promoted.studentId);
          return res.json({
            login: true, portal: 'student', token, ws_token: wsToken,
            must_change_password: false,
            promotedFromApplicant: true,
            student: {
              school_id: schoolId, student_id: promoted.studentId,
              first_name: promoted.firstName, last_name: promoted.lastName,
              school_logo: school.logo || ''
            },
            resumeExamId,
            redirect: resumeExamId ? `/student/exam-session/${resumeExamId}` : '/student/dashboard'
          });
        }
        // Approved but the student row is missing (legacy data): keep the
        // applicant session so they can still see the application state.
      }
      const token = signToken({
        portal: 'applicant',
        school_id: schoolId,
        registration_id: applicant._id,
        applicant_username: applicant.applicantUsername,
        must_change_password: false
      });
      setTokenCookie(res, token);
      return res.json({
        login: true,
        portal: 'applicant',
        token,
        must_change_password: false,
        applicant: {
          school_id: schoolId,
          registration_id: applicant._id,
          username: applicant.applicantUsername,
          application_number: applicant.applicationNumber || '',
          full_name: applicant.studentInfo ? applicant.studentInfo.fullName : '',
          status: applicant.status,
          school_logo: school.logo || ''
        },
        redirect: '/applicant'
      });
    }

    return res.status(400).json({ error: 'Invalid credentials. Check the school, username, and password, then try again.' });
  } catch (err) {
    console.error('[auth.js] unified login error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

router.post('/logout', async (req, res) => {
  // Read from the cookie *or* the Authorization header — /me does the same, so
  // Bearer clients are not left appearing logged in after signing out.
  const token = getToken(req);
  if (token) {
    try {
      const payload = verifyToken(token);
      if (payload) {
        if (payload.portal === 'student') {
          await Student.updateOne({ schoolId: payload.school_id, studentId: payload.student_id }, { isOnline: false, lastSeen: new Date() });
        } else if (payload.portal === 'admin') {
          await Admin.updateOne({ _id: payload.admin_id }, { isOnline: false, lastSeen: new Date() });
        } else if (payload.portal === 'parent') {
          await Parent.updateOne({ schoolId: payload.school_id, username: payload.username }, { isOnline: false, lastSeen: new Date() });
        }
      }
    } catch  {}
  }
  clearTokenCookie(res);
  res.json({ ok: true });
});

router.get('/me', async (req, res) => {
  const token = getToken(req);
  if (!token) return res.json({ loggedIn: false });
  const payload = verifyToken(token);
  if (!payload) return res.json({ loggedIn: false });
  const resumeExamId = payload.portal === 'student'
    ? await getResumeExamId(payload.school_id, payload.student_id)
    : null;

  // For students, reflect the CURRENT suspension state (not the stale JWT) so
  // a student suspended after logging in is immediately routed to the
  // suspended screen on session restore instead of the dashboard.
  let session = { ...payload, resumeExamId };
  // School branding for every portal's shell, read live so a logo change shows
  // up on the next session restore instead of at the next login.
  if (payload.school_id) {
    try {
      const school = await School.findById(payload.school_id).select('logo isPremium premium').lean();
      session.school_logo = (school && school.logo) || '';
      session.is_premium = !!(school && (school.isPremium || (school.premium && school.premium.active)));
    } catch  { /* non-fatal */ }
  }
  if (payload.portal === 'student') {
    try {
      const student = await Student.findOne({ schoolId: payload.school_id, studentId: payload.student_id });
      if (!student) {
        // The account no longer exists under this session's school: it was
        // deleted, or transferred to another school. Either way the token is
        // stale — sign the session out so the next login resolves the account
        // where it now lives instead of showing pages scoped to a school the
        // student has left.
        return res.json({ loggedIn: false });
      }
      session.is_suspended = !!student.isSuspended;
      session.suspension_reason = student.suspensionReason || '';
      // Read live, like the suspension flag: the token's copy goes stale when an
      // admin resets the password (or after a change-password request), and a
      // stale `true` would trap the student in forced mode where the form hides
      // the current-password field the API then demands.
      session.must_change_password = student.mustChangePassword !== false;
      // Live, so a profile name change shows after reload instead of waiting
      // for the next login to mint a fresh token.
      session.first_name = student.firstName;
      session.last_name = student.lastName;
      session.profile_image = student.profileImage || '';
    } catch  { /* non-fatal */ }
  }
  if (payload.portal === 'admin') {
    // Hand the client this account's capabilities so the UI can hide what the API
    // would refuse. Purely a usability measure -- every check is re-applied
    // server-side -- but without it a registrar is shown a Timetable tab that
    // 403s on save, which reads as a broken app rather than a deliberate rule.
    // Read live rather than from the token, so a role change takes effect on the
    // next session restore instead of at the next token expiry.
    try {
      const { permissionsFor } = require('../auth/permissions');
      const admin = await Admin.findOne({ _id: payload.admin_id, schoolId: payload.school_id })
        .select('role isActive fullName categoryId profileImage higherExamCreator').lean();
      session.role = admin ? admin.role : payload.role;
      session.is_active = admin ? admin.isActive !== false : true;
      // A higher exam creator (the regional exam account) carries its flag on
      // the client session so pages can render authoring controls for it.
      session.higher_exam_creator = admin ? admin.higherExamCreator === true : false;
      // The shell's account chip shows this, so it rides along with the other
      // live account fields rather than costing a second request per page load.
      session.profile_image = admin ? (admin.profileImage || '') : '';
      // Role permissions plus whatever the staff category grants, so the UI
      // hides nothing the API now allows.
      session.permissions = admin
        ? await permissionsForStaff(admin)
        : permissionsFor({ role: session.role });
      // The token's copy goes stale the moment the staff member renames
      // themselves on the Profile page; this keeps the header name truthful.
      if (admin && admin.fullName) session.full_name = admin.fullName;
    } catch  { /* non-fatal */ }
  }
  if (payload.portal === 'parent') {
    try {
      const parent = await Parent.findOne({ schoolId: payload.school_id, username: payload.username });
      if (!parent) {
        // Same staleness rule as students: the guardian was deleted or moved to
        // another school with their child, so this token's school no longer
        // holds the account. Sign out and let the next login find it.
        return res.json({ loggedIn: false });
      }
      session.student_ids = parent.studentIds || [];
      session.must_change_password = parent.mustChangePassword;
      if (parent.fullName) session.full_name = parent.fullName;
      session.profile_image = parent.profileImage || '';
    } catch  { /* non-fatal */ }
  }
  if (payload.portal === 'applicant') {
    try {
      const reg = await Registration.findOne({ _id: payload.registration_id, schoolId: payload.school_id });
      if (!reg) return res.json({ loggedIn: false });
      session.status = reg.status;
      session.applicant_username = reg.applicantUsername;
      session.application_number = reg.applicationNumber || '';
      session.full_name = reg.studentInfo ? reg.studentInfo.fullName : '';
      // Once approved, the applicant session upgrades to a real student session
      // in place. Their credentials do not change; only the portal they land in.
      if (reg.status === 'approved') {
        const student = await Student.findOne({
          schoolId: payload.school_id,
          $or: [{ studentId: reg.generated && reg.generated.studentId }, { registrationId: reg._id }]
        });
        if (student && !student.isSuspended) {
          const wsToken = generateWsToken();
          const token = signToken({
            portal: 'student', school_id: payload.school_id, student_id: student.studentId,
            first_name: student.firstName, last_name: student.lastName,
            ws_token: wsToken, is_suspended: false, must_change_password: false
          });
          setTokenCookie(res, token);
          session = {
            ...session,
            portal: 'student',
            student_id: student.studentId,
            first_name: student.firstName,
            last_name: student.lastName,
            ws_token: wsToken,
            is_suspended: false,
            must_change_password: false,
            promotedFromApplicant: true,
            resumeExamId: await getResumeExamId(payload.school_id, student.studentId)
          };
        }
      }
    } catch  { /* non-fatal */ }
  }
  if (payload.portal === 'superadmin') {
    try {
      const sa = await SuperAdmin.findById(payload.super_admin_id).select('fullName profileImage').lean();
      if (sa && sa.fullName) session.full_name = sa.fullName;
      session.profile_image = sa ? (sa.profileImage || '') : '';
    } catch  { /* non-fatal */ }
  }
  res.json({ loggedIn: true, session });
});

router.get('/schools', async (req, res) => {
  const schools = await School.find().sort({ createdAt: -1 });
  // logo rides along so the login card can head itself with the selected
  // school's branding.
  res.json({ schools: schools.map(s => ({ _id: s._id, name: s.name, logo: s.logo || '' })) });
});

// Public: a new school can request to join the platform.
router.post('/school-request', async (req, res) => {
  try {
    const { schoolName, contactName, contactEmail, region, adminUsername, adminFullName, adminPassword, message } = req.body;
    if (!schoolName || !adminUsername || !adminFullName || !adminPassword) {
      return res.status(400).json({ error: 'School name, admin username, admin full name, and a password are required.' });
    }
    if (adminPassword.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    const { SchoolRequest } = require('../models');
    const existing = await SchoolRequest.findOne({ schoolName: new RegExp(`^${schoolName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i'), status: 'pending' });
    if (existing) return res.status(400).json({ error: 'A request for this school is already pending review.' });
    const request = await SchoolRequest.create({
      schoolName, contactName: contactName || '', contactEmail: contactEmail || '',
      region: region || '', adminUsername, adminFullName, message: message || '',
      adminPasswordHash: await bcrypt.hash(adminPassword, 10)
    });
    res.json({ request });
  } catch (err) {
    console.error('[auth.js] school-request error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Logged-in students set a new password of their own (self-service). Verifies the
// current password for security, EXCEPT on first login when the student must
// change the school-assigned default — there the current password is skipped.
// Admins never see a student's password.
router.post('/student/change-password', requireStudentActive, passwordChangeLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword) {
      return res.status(400).json({ error: 'New password is required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    const student = req.student;
    if (!student.mustChangePassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password is required.' });
      }
      if (!(await bcrypt.compare(currentPassword, student.passwordHash))) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
    }
    student.passwordHash = await bcrypt.hash(newPassword, 10);
    student.mustChangePassword = false;
    await student.save();
    res.json({ ok: true, message: 'Your password has been updated.' });
  } catch (err) {
    console.error('[auth.js] student change-password error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Parent (family member) changes their own password.
router.post('/parent/change-password', requireParent, passwordChangeLimiter, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (!newPassword || newPassword.length < 6) {
      return res.status(400).json({ error: 'New password must be at least 6 characters.' });
    }
    const parent = req.parent;
    if (!parent.mustChangePassword) {
      if (!currentPassword) {
        return res.status(400).json({ error: 'Current password is required.' });
      }
      if (!(await bcrypt.compare(currentPassword, parent.passwordHash))) {
        return res.status(400).json({ error: 'Current password is incorrect.' });
      }
    }
    parent.passwordHash = await bcrypt.hash(newPassword, 10);
    parent.mustChangePassword = false;
    await parent.save();
    res.json({ ok: true, message: 'Your password has been updated.' });
  } catch (err) {
    console.error('[auth.js] parent change-password error:', err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
