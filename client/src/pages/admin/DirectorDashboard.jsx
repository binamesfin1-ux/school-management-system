import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import Icon from '../../components/Icon';
import api from '../../api';
import '../pages.css';
import './DirectorDashboard.css';

const ROLE_LABELS = {
  admin: 'Director',
  director: 'Director',
  academics: 'Academic coordinator',
  homeroom_teacher: 'Homeroom teacher',
  subject_teacher: 'Subject teacher',
  registrar: 'Registrar',
  cafeteria_manager: 'Cafeteria manager'
};

const LEAVE_TYPE_LABELS = {
  leave: 'Staff leave',
  reason: 'Absence explanation',
  sick_card: 'Sick card'
};

const EXAM_STATUS = {
  pending: 'Scheduled',
  active: 'Live',
  closed: 'Closed'
};

const QUICK_ACTIONS = [
  { to: '/admin/students', label: 'Student roster', icon: 'users' },
  { to: '/admin/teacher-add', label: 'Add staff', icon: 'user' },
  { to: '/admin/absence', label: 'Leave queue', icon: 'checkCircle' },
  { to: '/admin/analytics-report', label: 'Analytics', icon: 'trend' }
];

async function fetchDashboard() {
  const response = await api.get('/admin/dashboard');
  return response.data;
}

function number(value) {
  return Number(value || 0).toLocaleString();
}

function firstName(name) {
  return String(name || '').trim().split(/\s+/)[0] || 'Director';
}

function todayLabel(value) {
  // The server tells us which local school day the attendance numbers cover.
  // Fall back to the browser clock only if that field is missing.
  const date = parseDate(value) || new Date();
  return new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'long',
    day: 'numeric'
  }).format(date);
}

function parseDate(value) {
  if (!value) return null;
  // Leave dates arrive as YYYY-MM-DD. Parsing them through the platform's UTC
  // midnight can show the previous day west of Greenwich, so keep date-only
  // values on the local calendar.
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const [year, month, day] = value.split('-').map(Number);
    return new Date(year, month - 1, day);
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const date = parseDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric'
  }).format(date);
}

function formatTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  return new Intl.DateTimeFormat(undefined, {
    hour: 'numeric',
    minute: '2-digit'
  }).format(date);
}

function relativeTime(value) {
  const date = parseDate(value);
  if (!date) return '';
  const seconds = Math.max(0, Math.round((Date.now() - date.getTime()) / 1000));
  if (seconds < 60) return 'Just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatDate(value);
}

function dateRange(from, to) {
  const start = formatDate(from);
  const end = formatDate(to);
  if (!start && !end) return 'Dates not recorded';
  if (!end || start === end) return start || end;
  return `${start} – ${end}`;
}

function timestampSuffix(value) {
  const relative = relativeTime(value);
  return relative ? ` · ${relative}` : '';
}

function dateParts(value) {
  const date = parseDate(value);
  if (!date) return { day: '—', month: '' };
  return {
    day: new Intl.DateTimeFormat(undefined, { day: 'numeric' }).format(date),
    month: new Intl.DateTimeFormat(undefined, { month: 'short' }).format(date).toUpperCase()
  };
}

function roleLabel(role) {
  return ROLE_LABELS[role] || String(role || 'Staff').replace(/_/g, ' ');
}

function leaveType(type) {
  return LEAVE_TYPE_LABELS[type] || 'Leave request';
}

function examStatus(status) {
  return EXAM_STATUS[status] || status || 'Scheduled';
}

function humanizeAction(action) {
  const text = String(action || 'activity').replace(/[_-]+/g, ' ').trim();
  return text ? text[0].toUpperCase() + text.slice(1) : 'Activity';
}

function QueueSection({ icon, title, count, to, emptyText, items, renderItem, tone }) {
  return (
    <section className={`dd-queue-card dd-queue-${tone}`} aria-label={`${title} queue`}>
      <div className="dd-queue-head">
        <span className="dd-queue-icon" aria-hidden="true"><Icon name={icon} size={16} /></span>
        <div>
          <h3>{title}</h3>
          <span className="dd-queue-count">{count ? `${count} waiting` : 'Nothing waiting'}</span>
        </div>
        <Link to={to} className="dd-queue-link" aria-label={`Open ${title}`}>
          Open <Icon name="chevronRight" size={14} />
        </Link>
      </div>

      {count === 0 ? (
        <div className="dd-queue-empty">
          <Icon name="checkCircle" size={15} />
          <span>{emptyText}</span>
        </div>
      ) : items.length === 0 ? (
        <div className="dd-queue-empty">
          <Icon name="alertCircle" size={15} />
          <span>No details were returned. Open the queue to review it.</span>
        </div>
      ) : (
        <div className="dd-queue-items">
          {items.slice(0, 2).map((item) => (
            <div className="dd-queue-item" key={item.id}>
              {renderItem(item)}
            </div>
          ))}
        </div>
      )}

      {count > 2 && (
        <Link to={to} className="dd-queue-more">View all {count} <Icon name="chevronRight" size={13} /></Link>
      )}
    </section>
  );
}

function AttendanceRing({ attendance }) {
  return (
    <div
      className="dd-ring"
      style={{ '--dd-rate': `${attendance.rate ?? 0}%` }}
      role="img"
      aria-label={`${attendance.rate ?? 0}% present or late across ${attendance.recorded} attendance records marked today`}
    >
      <div className="dd-ring-inner">
        <strong>{attendance.rate ?? 0}%</strong>
        <span>present or late</span>
      </div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="page dd-page" aria-busy="true" aria-label="Loading director dashboard">
      <div className="dd-skeleton dd-skeleton-header">
        <span className="dd-skeleton-line dd-skeleton-line-sm" />
        <span className="dd-skeleton-line dd-skeleton-line-lg" />
        <span className="dd-skeleton-line dd-skeleton-line-md" />
      </div>
      <div className="dd-skeleton-grid">
        {[0, 1, 2, 3].map((item) => <div className="dd-skeleton dd-skeleton-card" key={item} />)}
      </div>
      <div className="dd-skeleton-panels">
        <div className="dd-skeleton dd-skeleton-panel" />
        <div className="dd-skeleton dd-skeleton-panel" />
      </div>
    </div>
  );
}

export default function DirectorDashboard() {
  const { session } = useAuth();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [refreshError, setRefreshError] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const next = await fetchDashboard();
        if (!active) return;
        setData(next);
        setError('');
      } catch (err) {
        if (!active) return;
        setData(null);
        setError(err.response?.data?.error || 'The director overview could not be loaded.');
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, []);

  const refresh = useCallback(async () => {
    setRefreshing(true);
    setRefreshError('');
    try {
      const next = await fetchDashboard();
      setData(next);
      setError('');
    } catch (err) {
      setRefreshError(err.response?.data?.error || 'Could not refresh the overview. Showing the last loaded data.');
    } finally {
      setRefreshing(false);
    }
  }, []);

  if (loading) return <LoadingSkeleton />;

  if (error || !data) {
    return (
      <div className="page dd-page">
        <div className="dd-error-panel" role="alert">
          <span className="dd-error-icon"><Icon name="alertCircle" size={24} /></span>
          <div>
            <h1>We couldn&apos;t load the director overview</h1>
            <p>{error || 'The server did not return the director dashboard data.'}</p>
            <button type="button" className="btn btn-primary btn-sm" onClick={refresh} disabled={refreshing}>
              <Icon name="refresh" size={14} /> {refreshing ? 'Trying again…' : 'Try again'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const overview = data.director;
  if (!overview) {
    return (
      <div className="page dd-page">
        <div className="dd-error-panel" role="alert">
          <span className="dd-error-icon"><Icon name="alertCircle" size={24} /></span>
          <div>
            <h1>Director overview unavailable</h1>
            <p>
              Your session is signed in, but the school-wide overview was not returned.
              Refresh the page, and if this continues, check the server log.
            </p>
            <button type="button" className="btn btn-primary btn-sm" onClick={refresh} disabled={refreshing}>
              <Icon name="refresh" size={14} /> {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const { metrics, attendance, queues, recentActivity, upcomingExams, enrollmentByGrade, staffByRole } = overview;
  const analysis = data.analysis;
  const maxGrade = enrollmentByGrade.reduce((max, row) => Math.max(max, row.students || 0), 0);
  const subjects = (analysis?.subjectAverages || []).slice(0, 5);
  const topStudents = (analysis?.topSchool || []).slice(0, 5);
  const staffRoles = staffByRole.slice(0, 6);
  const generatedAt = overview.generatedAt || new Date().toISOString();

  const metricCards = [
    {
      key: 'students',
      label: 'Enrolled students',
      value: metrics.students,
      icon: 'users',
      tone: 'blue',
      hint: metrics.suspendedStudents
        ? `${number(metrics.suspendedStudents)} currently suspended`
        : 'No suspended students'
    },
    {
      key: 'staff',
      label: 'Active staff',
      value: metrics.staff,
      icon: 'briefcase',
      tone: 'violet',
      hint: `${staffByRole.length} staff ${staffByRole.length === 1 ? 'role' : 'roles'}`
    },
    {
      key: 'queues',
      label: 'Needs your decision',
      value: queues.total,
      icon: 'inbox',
      tone: 'amber',
      hint: queues.total ? 'Leave, transfers and print approvals' : 'All queues are clear'
    },
    {
      key: 'risk',
      label: 'Students at risk',
      value: metrics.atRiskStudents,
      icon: 'shield',
      tone: metrics.atRiskStudents ? 'red' : 'green',
      hint: metrics.atRiskStudents ? 'High or critical risk level' : 'No high-risk students'
    }
  ];

  return (
    <div className="page dd-page fade-in">
      <header className="dd-header">
        <div className="dd-header-copy">
          <span className="dd-eyebrow"><span className="dd-eyebrow-dot" aria-hidden="true" /> Director&apos;s office</span>
          <h1>Welcome back, {firstName(session?.full_name)}.</h1>
          <p>
            {overview.school.name || 'Your school'}
            {overview.academicYear ? <span> · Academic year {overview.academicYear}</span> : <span> · Academic year not set</span>}
          </p>
        </div>
        <div className="dd-header-actions">
          <span className="dd-date-chip"><Icon name="calendar" size={15} /> {todayLabel(overview.schoolDay)}</span>
          <button
            type="button"
            className="dd-refresh"
            onClick={refresh}
            disabled={refreshing}
            aria-busy={refreshing}
          >
            <Icon name="refresh" size={15} /> {refreshing ? 'Refreshing…' : 'Refresh'}
          </button>
        </div>
      </header>

      {refreshError && (
        <div className="dd-alert" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{refreshError}</span>
          <button type="button" onClick={refresh} disabled={refreshing}>Retry</button>
        </div>
      )}

      <nav className="dd-quick-actions" aria-label="Director quick actions">
        {QUICK_ACTIONS.map((action) => (
          <Link to={action.to} className="dd-quick-action" key={action.to}>
            <span className="dd-quick-icon"><Icon name={action.icon} size={15} /></span>
            {action.label}
            <Icon name="chevronRight" size={14} />
          </Link>
        ))}
      </nav>

      <section className="dd-metrics" aria-label="School overview">
        {metricCards.map((card) => (
          <div className={`dd-metric dd-metric-${card.tone}`} key={card.key}>
            <span className="dd-metric-icon" aria-hidden="true"><Icon name={card.icon} size={19} /></span>
            <div className="dd-metric-body">
              <span className="dd-metric-label">{card.label}</span>
              <strong>{number(card.value)}</strong>
              <span className="dd-metric-hint">{card.hint}</span>
            </div>
          </div>
        ))}
      </section>

      <div className="dd-grid dd-grid-top">
        <section className="dd-panel dd-attention" aria-labelledby="dd-attention-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">Action centre</span>
              <h2 id="dd-attention-title">Needs your decision</h2>
              <p>Only requests routed to you are counted here.</p>
            </div>
            <span className={`dd-count-pill ${queues.total ? 'has-items' : 'is-clear'}`}>
              {queues.total ? `${queues.total} open` : 'All clear'}
            </span>
          </div>

          {queues.total === 0 ? (
            <div className="dd-clear">
              <span className="dd-clear-icon"><Icon name="checkCircle" size={22} /></span>
              <div>
                <strong>Nothing waiting.</strong>
                <p>Staff leave, transfers and report-card print requests will appear here when they need you.</p>
              </div>
            </div>
          ) : (
            <div className="dd-queues">
              <QueueSection
                icon="checkCircle"
                title="Staff leave"
                count={queues.leave.count}
                to="/admin/absence"
                emptyText="No staff leave is waiting."
                items={queues.leave.items}
                tone="blue"
                renderItem={(item) => (
                  <>
                    <strong>{item.name}</strong>
                    <span>{roleLabel(item.role)} · {leaveType(item.type)}</span>
                    <small>{dateRange(item.fromDate, item.toDate)}{timestampSuffix(item.createdAt)}</small>
                    {item.reason && <p title={item.reason}>{item.reason}</p>}
                  </>
                )}
              />
              <QueueSection
                icon="refresh"
                title="Transfers"
                count={queues.transfers.count}
                to="/admin/transfers"
                emptyText="No transfer releases are waiting."
                items={queues.transfers.items}
                tone="violet"
                renderItem={(item) => (
                  <>
                    <strong>{item.studentName}</strong>
                    <span>
                      Grade {item.grade ?? '—'}
                      {item.destinationName ? ` → ${item.destinationName}` : ''}
                    </span>
                    <small>{item.requestedByName || 'Registrar'}{timestampSuffix(item.createdAt)}</small>
                    {item.reason && <p title={item.reason}>{item.reason}</p>}
                  </>
                )}
              />
              <QueueSection
                icon="printer"
                title="Report cards"
                count={queues.printRequests.count}
                to="/admin/report-cards"
                emptyText="No print approvals are waiting."
                items={queues.printRequests.items}
                tone="amber"
                renderItem={(item) => (
                  <>
                    <strong>{item.requesterName}</strong>
                    <span>
                      {item.scope === 'class'
                        ? `Grade ${item.grade ?? '—'}${item.section ? ` · Section ${item.section}` : ''}`
                        : 'Single report card'}
                    </span>
                    <small>{roleLabel(item.requesterRole)}{timestampSuffix(item.createdAt)}</small>
                    {item.reason && <p title={item.reason}>{item.reason}</p>}
                  </>
                )}
              />
            </div>
          )}
        </section>

        <section className="dd-panel dd-today" aria-labelledby="dd-today-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">School day</span>
              <h2 id="dd-today-title">Today at a glance</h2>
            </div>
          </div>

          {attendance.recorded > 0 ? (
            <div className="dd-attendance">
              <AttendanceRing attendance={attendance} />
              <div className="dd-attendance-legend">
                <span><i className="is-present" /> Present <strong>{number(attendance.present)}</strong></span>
                <span><i className="is-late" /> Late <strong>{number(attendance.late)}</strong></span>
                <span><i className="is-absent" /> Absent <strong>{number(attendance.absent)}</strong></span>
                <span><i className="is-excused" /> Excused <strong>{number(attendance.excused)}</strong></span>
                <span><i className="is-leave" /> Approved leave <strong>{number(attendance.leave)}</strong></span>
              </div>
              <p className="dd-panel-note">
                {number(attendance.recorded)} attendance {attendance.recorded === 1 ? 'record' : 'records'} marked today.
              </p>
            </div>
          ) : (
            <div className="dd-empty-inline">
              <span className="dd-empty-icon"><Icon name="clock" size={20} /></span>
              <div>
                <strong>Register not marked yet</strong>
                <p>Today&apos;s attendance will appear here once a class register is recorded.</p>
                <Link to="/admin/attendance">Open attendance <Icon name="chevronRight" size={13} /></Link>
              </div>
            </div>
          )}

          <div className="dd-today-facts">
            <div>
              <span>Academic year</span>
              <strong>{overview.academicYear || 'Not set'}</strong>
            </div>
            <div>
              <span>Marks on file</span>
              <strong>{number(metrics.marks)}</strong>
            </div>
            <div>
              <span>Subjects</span>
              <strong>{number(metrics.subjects)}</strong>
            </div>
          </div>
        </section>
      </div>

      <div className="dd-grid dd-grid-middle">
        <section className="dd-panel dd-enrollment" aria-labelledby="dd-enrollment-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">Enrollment</span>
              <h2 id="dd-enrollment-title">Students by grade</h2>
              <p>{number(metrics.students)} enrolled students.</p>
            </div>
            <Link to="/admin/students" className="dd-panel-link">All students <Icon name="chevronRight" size={14} /></Link>
          </div>

          {enrollmentByGrade.length ? (
            <div className="dd-bars">
              {enrollmentByGrade.map((row) => (
                <div className="dd-bar-row" key={row.grade ?? 'unassigned'}>
                  <span className="dd-bar-label">Grade {row.grade ?? '—'}</span>
                  <div className="dd-bar-track" aria-hidden="true">
                    <span
                      className="dd-bar-fill"
                      style={{ width: `${maxGrade ? Math.max(4, Math.round((row.students / maxGrade) * 100)) : 0}%` }}
                    />
                  </div>
                  <strong>{number(row.students)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="dd-empty-inline">
              <span className="dd-empty-icon"><Icon name="users" size={20} /></span>
              <div>
                <strong>No enrolled students yet</strong>
                <p>Enrollment by grade will appear after the registrar adds or admits students.</p>
                <Link to="/admin/students">Open student roster <Icon name="chevronRight" size={13} /></Link>
              </div>
            </div>
          )}
        </section>

        <section className="dd-panel dd-staff" aria-labelledby="dd-staff-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">Team</span>
              <h2 id="dd-staff-title">Staff by role</h2>
              <p>{number(metrics.staff)} active staff accounts.</p>
            </div>
            <Link to="/admin/teachers" className="dd-panel-link">All staff <Icon name="chevronRight" size={14} /></Link>
          </div>

          {staffRoles.length ? (
            <div className="dd-role-list">
              {staffRoles.map((row) => (
                <div className="dd-role-row" key={row.role || 'unknown'}>
                  <span className="dd-role-dot" aria-hidden="true" />
                  <span>{roleLabel(row.role)}</span>
                  <strong>{number(row.staff)}</strong>
                </div>
              ))}
            </div>
          ) : (
            <div className="dd-empty-inline">
              <span className="dd-empty-icon"><Icon name="briefcase" size={20} /></span>
              <div>
                <strong>No active staff accounts</strong>
                <p>Staff will appear here once their accounts are active.</p>
                <Link to="/admin/teacher-add">Add staff <Icon name="chevronRight" size={13} /></Link>
              </div>
            </div>
          )}
        </section>
      </div>

      <section className="dd-panel dd-performance" aria-labelledby="dd-performance-title">
        <div className="dd-panel-head">
          <div>
            <span className="dd-kicker">Academic snapshot</span>
            <h2 id="dd-performance-title">Teaching and learning</h2>
            <p>Based on recorded marks{analysis?.academicYear ? ` for ${analysis.academicYear}` : ''}.</p>
          </div>
          <Link to="/admin/analytics-report" className="dd-panel-link">Open analytics <Icon name="chevronRight" size={14} /></Link>
        </div>

        {subjects.length || topStudents.length ? (
          <>
            <div className="dd-performance-grid">
              <div>
                <h3 className="dd-subhead">Subject averages</h3>
                {subjects.length ? (
                  <div className="dd-subject-bars">
                    {subjects.map((subject) => (
                      <div className="dd-subject-row" key={subject.name}>
                        <div className="dd-subject-meta">
                          <span>{subject.name}</span>
                          <strong>{subject.average}%</strong>
                        </div>
                        <div className="dd-bar-track" aria-hidden="true">
                          <span
                            className="dd-bar-fill is-accent"
                            style={{ width: `${Math.max(0, Math.min(100, Number(subject.average) || 0))}%` }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="dd-muted">No subject averages are available yet.</p>
                )}
              </div>

              <div>
                <h3 className="dd-subhead">Top students</h3>
                {topStudents.length ? (
                  <ol className="dd-top-students">
                    {topStudents.map((student, index) => (
                      <li key={student.studentId || `${student.name}-${index}`}>
                        <span className="dd-rank">{index + 1}</span>
                        <div>
                          <strong>{student.name}</strong>
                          <span>Grade {student.grade ?? '—'}{student.section ? ` · Section ${student.section}` : ''}</span>
                        </div>
                        <strong className="dd-top-avg">{student.avg}%</strong>
                      </li>
                    ))}
                  </ol>
                ) : (
                  <p className="dd-muted">No student averages are available yet.</p>
                )}
              </div>
            </div>

            <div className="dd-performance-foot">
              <span>Highest mark <strong>{analysis?.highestMark ?? '—'}</strong></span>
              <span>Subjects analyzed <strong>{analysis?.subjectAverages?.length ?? 0}</strong></span>
              <span>Marks analyzed <strong>{number(analysis?.markCount ?? metrics.marks)}</strong></span>
            </div>
          </>
        ) : metrics.marks > 0 ? (
          <div className="dd-empty-inline">
            <span className="dd-empty-icon"><Icon name="alertCircle" size={20} /></span>
            <div>
              <strong>Academic analysis unavailable</strong>
              <p>{number(metrics.marks)} marks are on file, but the averages could not be calculated. Open analytics to review the records.</p>
              <Link to="/admin/analytics-report">Open analytics <Icon name="chevronRight" size={13} /></Link>
            </div>
          </div>
        ) : (
          <div className="dd-empty-inline">
            <span className="dd-empty-icon"><Icon name="trend" size={20} /></span>
            <div>
              <strong>No marks recorded yet</strong>
              <p>Subject averages and top students will appear once teachers enter marks.</p>
              <Link to="/admin/report-cards">Open report cards <Icon name="chevronRight" size={13} /></Link>
            </div>
          </div>
        )}
      </section>

      <div className="dd-grid dd-grid-feed">
        <section className="dd-panel dd-exams" aria-labelledby="dd-exams-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">Calendar</span>
              <h2 id="dd-exams-title">Upcoming exams</h2>
            </div>
            <Link to="/admin/exams" className="dd-panel-link">All exams <Icon name="chevronRight" size={14} /></Link>
          </div>

          {upcomingExams.length ? (
            <div className="dd-exam-list">
              {upcomingExams.map((exam) => {
                const parts = dateParts(exam.scheduledStart);
                return (
                  <div className="dd-exam-row" key={exam.id}>
                    <div className="dd-exam-date">
                      <strong>{parts.day}</strong>
                      <span>{parts.month}</span>
                    </div>
                    <div className="dd-exam-copy">
                      <strong>{exam.title}</strong>
                      <span>Grade {exam.gradeLevel ?? '—'} · {formatTime(exam.scheduledStart)}</span>
                    </div>
                    <span className={`dd-exam-status is-${exam.status}`}>{examStatus(exam.status)}</span>
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="dd-empty-inline">
              <span className="dd-empty-icon"><Icon name="calendar" size={20} /></span>
              <div>
                <strong>No exams scheduled</strong>
                <p>Future exam dates will appear here once they are scheduled.</p>
                <Link to="/admin/exams">Open exams <Icon name="chevronRight" size={13} /></Link>
              </div>
            </div>
          )}
        </section>

        <section className="dd-panel dd-activity" aria-labelledby="dd-activity-title">
          <div className="dd-panel-head">
            <div>
              <span className="dd-kicker">Audit trail</span>
              <h2 id="dd-activity-title">Recent activity</h2>
            </div>
            <Link to="/admin/activity" className="dd-panel-link">Full log <Icon name="chevronRight" size={14} /></Link>
          </div>

          {recentActivity.length ? (
            <ol className="dd-activity-list">
              {recentActivity.map((entry) => (
                <li key={entry.id}>
                  <span className={`dd-activity-dot is-${entry.actorType}`} aria-hidden="true" />
                  <div>
                    <p><strong>{entry.actorName}</strong> · {humanizeAction(entry.action)}</p>
                    <span>
                      {entry.targetType ? `${entry.targetType.replace(/_/g, ' ')} · ` : ''}
                      <time dateTime={entry.createdAt}>{relativeTime(entry.createdAt)}</time>
                    </span>
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <div className="dd-empty-inline">
              <span className="dd-empty-icon"><Icon name="history" size={20} /></span>
              <div>
                <strong>No activity recorded yet</strong>
                <p>School changes will appear here as staff work.</p>
              </div>
            </div>
          )}
        </section>
      </div>

      <footer className="dd-footer">
        <span><Icon name="clock" size={13} /> Last refreshed {formatTime(generatedAt)}</span>
        <span>Every number on this page comes from the school&apos;s live records.</span>
      </footer>
    </div>
  );
}
