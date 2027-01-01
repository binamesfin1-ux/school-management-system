import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const roleTone = (role) => {
  if (role === 'academics') return 'blue';
  if (role === 'homeroom_teacher') return 'green';
  return 'amber';
};

const roleLabel = (role) => {
  if (role === 'academics') return 'Coordinator';
  if (role === 'homeroom_teacher') return 'Homeroom';
  return 'Subject';
};

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

export default function AcademicsCoverage() {
  const { canEditCurriculum } = useRoleFlags();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [gradeFilter, setGradeFilter] = useState('');

  useEffect(() => {
    api.get('/academics/subject-coverage')
      .then((res) => setData(res.data))
      .catch((e) => setError(e.response?.data?.error || 'Could not load curriculum coverage.'))
      .finally(() => setLoading(false));
  }, []);

  const subjects = data?.subjects || [];
  const grades = useMemo(
    () => [...new Set(subjects.map((s) => s.gradeLevel))].sort((a, b) => a - b),
    [subjects]
  );
  const unstaffed = data?.unstaffed || [];
  const staffedCount = subjects.filter((s) => (s.teachers || []).length > 0).length;
  const visible = gradeFilter ? subjects.filter((s) => s.gradeLevel === Number(gradeFilter)) : subjects;

  if (loading) {
    return (
      <div className="pm-page page" aria-busy="true" aria-label="Loading curriculum coverage">
        <div className="pm-skeleton" style={{ height: 160 }} />
        <div className="pm-stat-grid">
          {[0, 1, 2, 3].map((key) => <div className="pm-skeleton" style={{ height: 84 }} key={key} />)}
        </div>
        <div className="pm-card-grid">
          {[0, 1, 2, 3, 4, 5].map((key) => <div className="pm-skeleton" style={{ height: 150 }} key={key} />)}
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="pm-page page">
        <div className="pm-alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>Curriculum coverage could not be loaded</strong>
            <p style={{ margin: '3px 0 0' }}>{error}</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Academics workspace</span>
          <h1 className="pm-title">Curriculum coverage</h1>
          <p className="pm-subtitle">
            Which subjects exist, which grades they run in, and who is teaching them. Gaps are
            surfaced as cards so nothing slips through the year unnoticed.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="book" size={13} /> {subjects.length} subjects</span>
            <span className="pm-chip"><Icon name="grad" size={13} /> {grades.length} grades</span>
            <span className={`pm-chip ${unstaffed.length ? 'is-warning' : 'is-ok'}`}>
              <Icon name={unstaffed.length ? 'alert' : 'checkCircle'} size={13} />
              {unstaffed.length ? `${unstaffed.length} unstaffed` : 'Every subject staffed'}
            </span>
          </div>
        </div>
        <div className="pm-hero-actions">
          <Link to="/academics/subjects" className="btn btn-primary">
            <Icon name="book" size={15} /> {canEditCurriculum ? 'Manage subjects' : 'View subjects'}
          </Link>
          <Link to="/academics/structure" className="btn btn-outline">
            <Icon name="layers" size={15} /> Structure
          </Link>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Coverage summary">
        <Stat icon="book" tone="violet" label="Subjects" value={subjects.length} hint="In the curriculum catalogue" />
        <Stat icon="grad" tone="blue" label="Grades covered" value={grades.length} hint="With at least one subject" />
        <Stat icon="userCheck" tone="green" label="Staffed" value={staffedCount} hint="Subjects with a teacher" />
        <Stat
          icon="alert"
          tone={unstaffed.length ? 'red' : 'green'}
          label="Unstaffed"
          value={unstaffed.length}
          hint={unstaffed.length ? 'Needs a teacher assigned' : 'No gaps'}
        />
      </section>

      {unstaffed.length > 0 && (
        <div className="pm-alert is-warning">
          <Icon name="alert" size={17} />
          <span>
            <strong>{unstaffed.length} subject{unstaffed.length === 1 ? ' has' : 's have'} no teacher assigned:</strong>{' '}
            {unstaffed.join(', ')}.
          </span>
        </div>
      )}

      <section className="pm-panel" aria-label="Coverage filters">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Directory</span>
            <h2 className="pm-panel-title">Subject coverage</h2>
            <p className="pm-panel-sub">Showing {visible.length} of {subjects.length} subjects.</p>
          </div>
          <div className="filters" style={{ marginBottom: 0 }}>
            <select value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)} aria-label="Filter by grade">
              <option value="">All grades</option>
              {grades.map((g) => <option key={g} value={g}>Grade {g}</option>)}
            </select>
          </div>
        </div>

        {visible.length === 0 ? (
          <div className="pm-empty">
            <span className="pm-empty-icon"><Icon name="book" size={17} /></span>
            <div>
              <strong>No subjects for this view</strong>
              <p>
                {canEditCurriculum
                  ? 'Add the first subject to start building the curriculum.'
                  : 'Ask the academic coordinator to create a subject.'}
              </p>
              {canEditCurriculum && <Link to="/academics/subjects">Add a subject <Icon name="chevronRight" size={12} /></Link>}
            </div>
          </div>
        ) : (
          <div className="pm-card-grid">
            {visible.map((subject) => {
              const teachers = subject.teachers || [];
              return (
                <article className="pm-card" key={subject._id}>
                  <div className="pm-card-top">
                    <span className="pm-card-icon"><Icon name="book" size={17} /></span>
                    <span className="pm-badge blue">Grade {subject.gradeLevel}</span>
                  </div>
                  <div>
                    <h3 className="pm-card-title">{subject.name}</h3>
                    <p className="pm-card-sub">{subject.stream ? `Stream ${subject.stream}` : 'No stream set'}</p>
                  </div>
                  <div className="pm-card-meta">
                    {teachers.length === 0 ? (
                      <span className="pm-badge red"><span className="pm-badge-dot" /> Unstaffed</span>
                    ) : (
                      teachers.slice(0, 3).map((teacher) => (
                        <span key={teacher._id} className={`pm-badge ${roleTone(teacher.role)}`} title={`${roleLabel(teacher.role)} · ${teacher.fullName || teacher.username}`}>
                          {teacher.fullName || teacher.username}
                        </span>
                      ))
                    )}
                    {teachers.length > 3 && <span className="pm-badge muted">+{teachers.length - 3}</span>}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
