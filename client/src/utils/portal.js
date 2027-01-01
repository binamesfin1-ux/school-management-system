import { useAuth } from '../context/AuthContext';
import { useWorkspaceScope } from '../context/WorkspaceScope';
import { P, sessionPermissions } from '../auth/permissions';

// The three staff workspaces share most of their pages (Students, Class List,
// Marks, Exams...). Those pages must link back into the workspace the user is
// actually standing in, otherwise a registrar who opens "Edit" gets bounced
// into the director's tree.
//
// This mirrors staffLanding() in server/src/routes/auth.js — keep them in sync.
export function portalBase(session) {
  if (session?.role === 'registrar') return '/registrar';
  if (session?.role === 'academics') return '/academics';
  if (session?.role === 'cafeteria_manager') return '/cafeteria';
  // Teaching staff have their own workspace too, so a link built on a shared
  // page (class list, marks, exams) stays under /teacher instead of sending
  // the teacher into the director's tree.
  if (session?.role === 'homeroom_teacher' || session?.role === 'subject_teacher') return '/teacher';
  return '/admin';
}

// Base path of a specialist workspace, or null when `scope` isn't one.
function workspaceBase(scope) {
  if (scope === 'academics') return '/academics';
  if (scope === 'registrar') return '/registrar';
  return null;
}

export function usePortalBase() {
  const { session } = useAuth();
  const scope = useWorkspaceScope();
  // Whoever stands in a specialist workspace navigates inside it — including a
  // director reviewing it — so notification and back links never drop them
  // into the director's tree mid-review.
  return workspaceBase(scope) || portalBase(session);
}

export function useRoleFlags() {
  const { session } = useAuth();
  const scope = useWorkspaceScope();
  const role = session?.role;
  const isDirector = role === 'admin' || role === 'director';
  const isAcademic = role === 'academics';
  const isRegistrar = role === 'registrar';

  // A director who opens the academics or registrar workspace is there to
  // oversee, and must see only what that role is allowed to see: no
  // director-only actions (promote/suspend, releasing any exam's results,
  // absence decisions the registrar cannot make) and links that stay inside
  // the workspace. Everywhere else this is null and nothing changes.
  const workspaceScoped = isDirector && (scope === 'academics' || scope === 'registrar');
  const viewAs = workspaceScoped ? scope : null;

  // The server sends the caller's resolved permission list on login and on
  // GET /api/auth/me. When it is there we defer to it, so the two write-domain
  // flags below can't drift away from what the API actually enforces. When it is
  // absent -- an older token minted before the field existed, or a student or
  // parent session, which never has one -- we fall back to the role rule, which
  // is the behaviour that shipped before the list did.
  //
  // Falling back to the role rule rather than to "false" matters: these flags
  // hide controls, and defaulting to false would strip working buttons from a
  // legitimate director the first time a cached session restored.
  const perms = sessionPermissions(session);
  const resolve = (permission, legacy) => (perms ? perms.includes(permission) : legacy);
  const isTeacher = role === 'homeroom_teacher' || role === 'subject_teacher';

  return {
    role,
    userId: session?.admin_id || null,
    isDirector,
    isAcademic,
    isRegistrar,
    // Set only when a director is standing inside a specialist workspace.
    workspaceScoped,
    // The role whose view the director is mirroring there, or null.
    viewAs,
    // Teachers: read the pages they are shown, edit only their own marks.
    isTeacher,
    higherExamCreator: session?.higher_exam_creator === true,
    // Who may create and author exams, mirroring the server's `examAuthorOnly`:
    // a teacher with at least one subject assigned, or a flagged higher exam
    // creator (the district/regional exam account). Callers pass the number of
    // subjects assigned to the account. Directors and academics are read-only.
    canAuthorExams: (subjectCount) => session?.higher_exam_creator === true
      || (isTeacher && Number(subjectCount) > 0),
    // The director may look into both specialist workspaces but cannot change
    // them, so the two write flags are false for them even though they can read.
    canEditCurriculum: resolve(P.CURRICULUM_EDIT, isAcademic),
    canEditAdmissions: resolve(P.STUDENTS_EDIT, isRegistrar),

    /**
     * Fine-grained check for pages that need more than the flags above.
     *
     * Fails open when the list is unknown, because every one of these is only
     * hiding a control the API would reject anyway -- a wrong "no" here reads
     * as a broken feature, whereas a wrong "yes" reads as today's 403.
     */
    can: (permission) => (perms ? perms.includes(permission) : true),
    /** True if the session holds at least one of the given permissions. */
    canAny: (list) => (perms ? list.some((p) => perms.includes(p)) : true),
    /** True only if the session holds every one of the given permissions. */
    canAll: (list) => (perms ? list.every((p) => perms.includes(p)) : true),

    // Links point into the workspace the user is standing in (see usePortalBase),
    // so a scoped director's page-to-page navigation stays in the workspace
    // under review instead of dropping back into /admin.
    base: workspaceBase(scope) || portalBase(session)
  };
}
