// ---------------------------------------------------------------------------
// BnexusAI user context.
//
// The AI only ever executes with an identity derived from the verified backend
// session + a fresh database re-read — never from values a client sends. The
// context carries the live role (so a demoted/dismissed account loses power
// immediately), the permissions the role actually holds, and the data scope the
// role is allowed to touch. Every tool checks this context before acting.
// ---------------------------------------------------------------------------

const { Student, Admin } = require('../models');
const { resolveRole, permissionsFor } = require('../auth/permissions');
const { isDirector, isRegistrar, isHomeroomTeacher, isSubjectTeacher, isAcademic } = require('../middleware/auth');

async function buildUserContext(payload) {
  if (!payload) return null;
  if (payload.portal === 'student') {
    const student = await Student.findOne({ schoolId: payload.school_id, studentId: payload.student_id })
      .select('studentId firstName lastName grade section stream academicYear status sex admissionDate academicHistory statusHistory transferredTo isSuspended')
      .lean();
    if (!student || student.isSuspended) return null;
    return {
      portal: 'student',
      schoolId: payload.school_id,
      role: 'student',
      roleLabel: 'Student',
      identity: { id: payload.student_id, studentId: payload.student_id, name: `${student.firstName} ${student.lastName}` },
      student,
      perms: [],
      isStaff: false
    };
  }

  if (payload.portal === 'admin') {
    const admin = await Admin.findById(payload.admin_id).select('schoolId role fullName isActive homeroomGrade homeroomSection').lean();
    if (!admin || String(admin.schoolId) !== String(payload.school_id)) return null;
    if (admin.isActive === false) return null;

    const session = { portal: 'admin', role: admin.role };
    const role = resolveRole(session, admin.role);
    if (!role) return null;

    if (!admin.homeroomGrade && !admin.homeroomSection && role === 'homeroom_teacher') {
      // A homeroom teacher with no class assignment has no class scope yet.
    }

    return {
      portal: 'admin',
      schoolId: payload.school_id,
      role,
      roleLabel: role === 'admin' || role === 'director' ? 'Director' : role === 'homeroom_teacher' ? 'Homeroom Teacher' : role === 'subject_teacher' ? 'Subject Teacher' : role === 'registrar' ? 'Registrar' : role === 'academics' ? 'Academics' : role,
      identity: { id: String(admin._id), name: admin.fullName },
      admin,
      homeroomGrade: admin.homeroomGrade ?? null,
      homeroomSection: admin.homeroomSection ?? null,
      perms: permissionsFor(session),
      isStaff: true,
      isDirector: isDirector(session),
      isRegistrar: isRegistrar(session),
      isHomeroomTeacher: isHomeroomTeacher(session),
      isSubjectTeacher: isSubjectTeacher(session),
      isAcademic: isAcademic(session)
    };
  }

  // portal 'superadmin' / 'parent' / unknown -> not a BnexusAI user
  return null;
}

// Does the context hold a permission? (checks the live role's actual list)
function ctxCan(ctx, permission) {
  return ctx && Array.isArray(ctx.perms) && ctx.perms.includes(permission);
}

const { PERMISSIONS } = require('../auth/permissions');

module.exports = { buildUserContext, ctxCan, PERMISSIONS };