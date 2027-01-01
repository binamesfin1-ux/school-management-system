import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { useRoleFlags } from '../../utils/portal';
import '../../components/portal.css';
import '../pages.css';
import '../../components/premium.css';

const QUICK_ACTIONS = [
  { to: '/academics/structure', icon: 'layers', title: 'Academic structure', sub: 'Years, terms, semesters and grade scales' },
  { to: '/academics/coverage', icon: 'map', title: 'Curriculum coverage', sub: 'Who teaches which subject' },
  { to: '/academics/subjects', icon: 'book', title: 'Subjects', sub: 'The curriculum catalogue' },
  { to: '/academics/exam-schedule', icon: 'calendar', title: 'Exam schedule', sub: 'Papers, dates and syllabus portions' },
  { to: '/academics/marks-entry', icon: 'clipboardList', title: 'Marks entry', sub: 'Record and review assessment' },
  { to: '/academics/report-cards', icon: 'scrollText', title: 'Report cards', sub: 'Publish results to families' },
  { to: '/academics/analytics', icon: 'trend', title: 'Analytics', sub: 'Performance across the school' },
  { to: '/academics/absence', icon: 'calendarOff', title: 'Leave & absence', sub: 'Review attendance requests' }
];

function Stat({ icon, tone, label, value, hint }) {
  return (
    <article className={`pm-stat pm-tone-${tone || 'blue'}`}>
      <span className="pm-stat-icon" aria-hidden="true"><Icon name={icon} size={18} /></span>
      <div className="pm-stat-body">
        <span className="pm-stat-value">{value}</span>
        <span className="pm-stat-label">{label}</span>
        {hint && <span className="pm-stat-hint">{hint}</span>}
      </div>
    </article>
  );
}

function LoadingState() {
  return (
    <div className="pm-page page" aria-busy="true" aria-label="Loading the academic overview">
      <div className="pm-skeleton" style={{ height: 170 }} />
      <div className="pm-stat-grid">
        {[0, 1, 2, 3, 4].map((key) => <div className="pm-skeleton" style={{ height: 84 }} key={key} />)}
      </div>
      <div className="pm-grid cols-2">
        <div className="pm-skeleton" style={{ height: 260 }} />
        <div className="pm-skeleton" style={{ height: 260 }} />
      </div>
    </div>
  );
}

function EmptyRow({ icon, title, hint }) {
  return (
    <div className="pm-empty">
      <span className="pm-empty-icon"><Icon name={icon} size={17} /></span>
      <div>
        <strong>{title}</strong>
        <p>{hint}</p>
      </div>
    </div>
  );
}

function fmtDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

function termRange(term) {
  const from = fmtDate(term?.startDate);
  const to = fmtDate(term?.endDate);
  if (!from && !to) return 'Dates not set';
  return `${from || '—'} – ${to || '—'}`;
}

export default function AcademicsDashboard() {
  const { canEditCurriculum } = useRoleFlags();
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.get('/academics/overview')
      .then((res) => { if (!cancelled) setData(res.data); })
      .catch((e) => {
        if (!cancelled) setError(e.response?.data?.error || 'Could not load the academic overview.');
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [reloadKey]);

  const retry = () => {
    setLoading(true);
    setError('');
    setReloadKey((key) => key + 1);
  };

  if (loading) return <LoadingState />;

  if (error) {
    return (
      <div className="pm-page page">
        <div className="pm-alert">
          <Icon name="alert" size={18} />
          <div>
            <strong>The academic overview could not be loaded</strong>
            <p style={{ margin: '3px 0 8px' }}>{error}</p>
            <button type="button" className="btn btn-outline btn-sm" onClick={retry}>Try again</button>
          </div>
        </div>
      </div>
    );
  }

  const {
    academicYear,
    years = [],
    counts = {},
    gradeScales = {},
    unassignedTeachers = [],
    openExams = [],
    terms = [],
    semesters = [],
    teachers = []
  } = data;

  const year = academicYear?.name || 'No academic year set';
  const missing = gradeScales?.missingGradeScales || [];
  const configuredGrades = gradeScales?.configuredGrades || [];
  const enrolledGrades = gradeScales?.enrolledGrades || [];
  const needsAttention = missing.length + unassignedTeachers.length;
  const marksHint = `${counts.manualMarks ?? 0} manual · ${counts.examMarks ?? 0} from exams`;
  const onlineStaff = teachers.filter((t) => t.isOnline).length;

  return (
    <div className="pm-page page fade-in">
      <header className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" aria-hidden="true" /> Academics workspace</span>
          <h1 className="pm-title">Academic overview</h1>
          <p className="pm-subtitle">
            The coordinator&apos;s view of the year — structure, coverage, assessment and the people
            who carry the curriculum, in one card-first workspace.
          </p>
          <div className="pm-chips">
            <span className="pm-chip"><Icon name="calendar" size={13} /> {year}</span>
            <span className="pm-chip"><Icon name="layers" size={13} /> {terms.length} term{terms.length === 1 ? '' : 's'}</span>
            <span className="pm-chip"><Icon name="clock" size={13} /> {semesters.length} semester{semesters.length === 1 ? '' : 's'}</span>
            <span className={`pm-chip ${needsAttention ? 'is-warning' : 'is-ok'}`}>
              <Icon name={needsAttention ? 'alert' : 'checkCircle'} size={13} />
              {needsAttention ? `${needsAttention} need attention` : 'Nothing outstanding'}
            </span>
          </div>
        </div>
        <div className="pm-hero-actions">
          <Link to="/academics/structure" className="btn btn-primary">
            <Icon name="layers" size={15} />
            {canEditCurriculum ? 'Manage structure' : 'View structure'}
          </Link>
          <Link to="/academics/coverage" className="btn btn-outline">
            <Icon name="map" size={15} /> Review coverage
          </Link>
        </div>
      </header>

      <section className="pm-stat-grid" aria-label="Academic summary">
        <Stat icon="users" tone="blue" label="Students" value={counts.students ?? 0} hint={`${enrolledGrades.length} enrolled grades`} />
        <Stat icon="book" tone="violet" label="Subjects" value={counts.subjects ?? 0} hint="Across the curriculum" />
        <Stat icon="grad" tone="green" label="Teaching staff" value={counts.teachers ?? 0} hint={`${onlineStaff} online now`} />
        <Stat icon="presentation" tone="amber" label="Exams" value={counts.exams ?? 0} hint={`${openExams.length} open right now`} />
        <Stat icon="clipboardList" tone="blue" label="Marks recorded" value={counts.marks ?? 0} hint={marksHint} />
      </section>

      {needsAttention > 0 && (
        <section className="pm-panel" aria-label="Needs attention">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Action centre</span>
              <h2 className="pm-panel-title">Needs attention</h2>
              <p className="pm-panel-sub">Small gaps that change what staff and families see.</p>
            </div>
            <span className="pm-count-pill has-items">{needsAttention} open</span>
          </div>
          <div className="pm-list">
            {missing.length > 0 && (
              <div className="pm-row">
                <div className="pm-row-main">
                  <span className="pm-avatar" aria-hidden="true"><Icon name="award" size={16} /></span>
                  <div>
                    <span className="pm-row-title">Grade scales missing for grade{missing.length > 1 ? 's' : ''} {missing.join(', ')}</span>
                    <span className="pm-row-sub">Students on those grades will not get a GPA in analytics.</span>
                  </div>
                </div>
                <div className="pm-row-side">
                  <Link to="/academics/structure" className="btn btn-sm btn-outline">Fix</Link>
                </div>
              </div>
            )}
            {unassignedTeachers.length > 0 && (
              <div className="pm-row">
                <div className="pm-row-main">
                  <span className="pm-avatar" aria-hidden="true"><Icon name="usersRound" size={16} /></span>
                  <div>
                    <span className="pm-row-title">
                      {unassignedTeachers.length} staff account{unassignedTeachers.length === 1 ? '' : 's'} without a subject or homeroom
                    </span>
                    <span className="pm-row-sub">{unassignedTeachers.map((t) => t.fullName || t.username).join(', ')}</span>
                  </div>
                </div>
                <div className="pm-row-side">
                  <Link to="/academics/coverage" className="btn btn-sm btn-outline">Review</Link>
                </div>
              </div>
            )}
          </div>
        </section>
      )}

      <div className="pm-grid ratio-2-1">
        <section className="pm-panel" aria-label="Open exams">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Assessment</span>
              <h2 className="pm-panel-title">Open exams</h2>
              <p className="pm-panel-sub">Pending and active assessment windows.</p>
            </div>
            <Link to="/academics/exams" className="pm-panel-link">All exams <Icon name="chevronRight" size={13} /></Link>
          </div>
          {!openExams.length ? (
            <EmptyRow icon="presentation" title="No open exams" hint="Pending or active exams will show up here." />
          ) : (
            <div className="pm-list">
              {openExams.map((exam) => (
                <div className="pm-row" key={exam._id}>
                  <div className="pm-row-main">
                    <span className="pm-avatar" aria-hidden="true"><Icon name="presentation" size={15} /></span>
                    <div>
                      <span className="pm-row-title">{exam.title}</span>
                      <span className="pm-row-sub">Grade {exam.gradeLevel}{exam.subject ? ` · ${exam.subject}` : ''}</span>
                    </div>
                  </div>
                  <div className="pm-row-side">
                    <span className={`pm-badge ${exam.status === 'active' ? 'green' : 'amber'}`}>
                      <span className="pm-badge-dot" /> {exam.status}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="pm-panel" aria-label="Academic year facts">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Calendar</span>
              <h2 className="pm-panel-title">Year at a glance</h2>
              <p className="pm-panel-sub">The calendar every record reads from.</p>
            </div>
          </div>
          <div className="pm-facts">
            <div className="pm-fact"><span>Current year</span><strong>{academicYear?.name || 'Not set'}</strong></div>
            <div className="pm-fact"><span>Years on file</span><strong>{years.length}</strong></div>
            <div className="pm-fact"><span>Terms</span><strong>{terms.length}</strong></div>
            <div className="pm-fact"><span>Semesters</span><strong>{semesters.length}</strong></div>
            <div className="pm-fact"><span>Enrolled grades</span><strong>{enrolledGrades.length}</strong></div>
            <div className="pm-fact"><span>Grade scales</span><strong>{configuredGrades.length}</strong></div>
          </div>
          <div style={{ marginTop: 12 }}>
            <Link to="/academics/structure" className="pm-panel-link">Open structure <Icon name="chevronRight" size={13} /></Link>
          </div>
        </section>
      </div>

      <div className="pm-grid cols-2">
        <section className="pm-panel" aria-label="Teaching staff">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Team</span>
              <h2 className="pm-panel-title">Teaching staff</h2>
              <p className="pm-panel-sub">Who is carrying the academic timetable.</p>
            </div>
            <Link to="/academics/teachers" className="pm-panel-link">School workforce <Icon name="chevronRight" size={13} /></Link>
          </div>
          {!teachers.length ? (
            <EmptyRow icon="usersRound" title="No academic staff yet" hint="Staff accounts can be created from the workforce directory." />
          ) : (
            <div className="pm-list">
              {teachers.map((teacher) => (
                <div className="pm-row" key={teacher._id}>
                  <div className="pm-row-main">
                    <span className="pm-avatar round" aria-hidden="true">
                      {(teacher.fullName || teacher.username || '?').slice(0, 2).toUpperCase()}
                    </span>
                    <div>
                      <span className="pm-row-title">{teacher.fullName || teacher.username}</span>
                      <span className="pm-row-sub">@{teacher.username}</span>
                    </div>
                  </div>
                  <div className="pm-row-side">
                    {teacher.role === 'academics' && <span className="pm-badge blue">Coordinator</span>}
                    <span className={`pm-badge ${teacher.isOnline ? 'green' : 'muted'}`}>
                      <span className="pm-badge-dot" /> {teacher.isOnline ? 'Online' : 'Offline'}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <section className="pm-panel" aria-label="Grade scale health">
          <div className="pm-panel-head">
            <div>
              <span className="pm-panel-kicker">Grading</span>
              <h2 className="pm-panel-title">Grade scale health</h2>
              <p className="pm-panel-sub">Every enrolled grade needs a scale for GPA.</p>
            </div>
            <span className={`pm-count-pill ${missing.length ? 'has-items' : 'is-clear'}`}>
              {missing.length ? `${missing.length} missing` : 'All covered'}
            </span>
          </div>
          <div className="pm-facts">
            <div className="pm-fact"><span>Enrolled grades</span><strong>{enrolledGrades.length}</strong></div>
            <div className="pm-fact"><span>Configured</span><strong>{configuredGrades.length}</strong></div>
            <div className="pm-fact"><span>Missing</span><strong>{missing.length}</strong></div>
          </div>
          <div style={{ marginTop: 12 }}>
            {missing.length ? (
              <div className="pm-alert is-warning">
                <Icon name="alert" size={16} />
                <span>No grade scale for grade{missing.length > 1 ? 's' : ''} <strong>{missing.join(', ')}</strong>. Analytics will omit their GPA.</span>
              </div>
            ) : (
              <div className="pm-alert is-success">
                <Icon name="checkCircle" size={16} />
                <span>Every enrolled grade has a configured scale.</span>
              </div>
            )}
          </div>
        </section>
      </div>

      <section className="pm-panel" aria-label="Quick actions">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Shortcuts</span>
            <h2 className="pm-panel-title">Jump to a workspace</h2>
            <p className="pm-panel-sub">The everyday tools the academic office reaches for.</p>
          </div>
        </div>
        <div className="pm-quick-grid">
          {QUICK_ACTIONS.map((action) => (
            <Link to={action.to} className="pm-quick" key={action.to}>
              <span className="pm-quick-icon"><Icon name={action.icon} size={16} /></span>
              <span className="pm-quick-copy">
                <strong>{action.title}</strong>
                <span>{action.sub}</span>
              </span>
              <Icon name="chevronRight" size={14} />
            </Link>
          ))}
        </div>
      </section>

      <section className="pm-panel" aria-label="Terms">
        <div className="pm-panel-head">
          <div>
            <span className="pm-panel-kicker">Timeline</span>
            <h2 className="pm-panel-title">Terms this year</h2>
            <p className="pm-panel-sub">Teaching periods inside the current academic year.</p>
          </div>
          <Link to="/academics/structure" className="pm-panel-link">Manage terms <Icon name="chevronRight" size={13} /></Link>
        </div>
        {!terms.length ? (
          <EmptyRow icon="layers" title="No terms configured" hint="Add terms to the current academic year to unlock semesters." />
        ) : (
          <div className="pm-timeline">
            {terms.map((term) => (
              <div className="pm-timeline-item" key={term._id}>
                <span className="pm-timeline-dot" aria-hidden="true" />
                <div className="pm-timeline-copy">
                  <strong>{term.name}{term.order != null ? ` · Term ${term.order}` : ''}</strong>
                  <span>{termRange(term)}</span>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

    </div>
  );
}
