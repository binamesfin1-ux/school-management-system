import DirectorDashboard from './DirectorDashboard';

// The /admin tree is the director's office. Teaching staff have their own
// workspace under /teacher (see components/teacher/TeacherLayout), so there is
// no second teacher dashboard here to drift back into the legacy design.
export default function AdminDashboard() {
  return <DirectorDashboard />;
}
