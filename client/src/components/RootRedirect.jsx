import { useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';

// One place that answers "where does this account belong?", so / and /login do
// not drift apart. These paths must match the routes in App.jsx.
// Academics and the registrar are separate workspaces with their own layout,
// so they never enter the director's /admin tree.
export function staffLanding(session) {
  switch (session?.role) {
    case 'registrar': return '/registrar';
    case 'academics': return '/academics';
    case 'cafeteria_manager': return '/cafeteria';
    case 'homeroom_teacher': return '/teacher';
    case 'subject_teacher': return '/teacher';
    default: return '/admin/dashboard';
  }
}

export default function RootRedirect() {
  const { session } = useAuth();
  const navigate = useNavigate();

  useEffect(() => {
    if (!session) {
      navigate('/welcome');
    } else if (session.portal === 'admin') {
      // A suspended school's director still lands on their dashboard like anyone
      // else; the server restricts which endpoints they can reach.
      navigate(staffLanding(session));
    } else if (session.portal === 'student') {
      if (session.resumeExamId) navigate(`/student/exam-session/${session.resumeExamId}`);
      else if (session.is_suspended) navigate('/student/suspended');
      // Honour the first-login/reset flag here too, not just on the login form:
      // a restored session that lands on / must still be sent to the forced
      // password screen.
      else navigate(session.must_change_password ? '/student/change-password' : '/student/dashboard');
    } else if (session.portal === 'parent') {
      navigate(session.must_change_password ? '/parent/change-password' : '/parent/dashboard');
    } else if (session.portal === 'applicant') {
      navigate('/applicant');
    } else if (session.portal === 'superadmin') {
      navigate(session.must_change_password ? '/superadmin/change-password' : '/superadmin/dashboard');
    }
  }, [session, navigate]);

  return null;
}
