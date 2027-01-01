import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import { useAuth } from '../../context/AuthContext';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

const TYPE_META = {
  frequent_absence: { label: 'Frequent absences', icon: '📋' },
  low_marks: { label: 'Low marks', icon: '📉' },
  grade_decline: { label: 'Grade decline', icon: '📊' },
  unacknowledged_absence: { label: 'Unanswered absence alert', icon: '🔔' }
};

const SEVERITY_LABEL = { watch: 'Watch', high: 'High', critical: 'Critical' };
const SEVERITY_COLOR = { watch: 'var(--amber)', high: '#f97316', critical: 'var(--danger)' };

function initials(firstName = '', lastName = '') {
  return `${(firstName[0] || '').toUpperCase()}${(lastName[0] || '').toUpperCase()}` || '?';
}

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
}

function isOpen(report) {
  return report.status !== 'acknowledged' && report.status !== 'dismissed' && report.status !== 'resolved';
}

export default function ParentDashboard() {
  const { session, logout } = useAuth();
  const navigate = useNavigate();
  const [data, setData] = useState(null);
  const [attention, setAttention] = useState([]);
  const [cards, setCards] = useState([]);
  const [err, setErr] = useState('');
  const [deletingAccount, setDeletingAccount] = useState(false);

  useEffect(() => {
    api.get('/family/children')
      .then(res => setData(res.data))
      .catch(e => setErr(e.response?.data?.error || 'Failed to load your family.'));

    api.get('/family/attention-reports')
      .then(res => setAttention(res.data.reports || []))
      .catch(() => setAttention([]));

    api.get('/family/report-cards')
      .then(res => setCards(res.data.cards || []))
      .catch(() => setCards([]));
  }, []);

  const children = data?.children || [];
  const openAttention = useMemo(() => attention.filter(isOpen), [attention]);
  const attendanceAvg = useMemo(() => {
    const values = children.map(c => c.attendanceRate).filter(v => v != null);
    return values.length ? Math.round(values.reduce((a, b) => a + b, 0) / values.length) : null;
  }, [children]);

  const name = session?.first_name || session?.full_name || session?.username || 'there';

  const acknowledgeRejection = async () => {
    setErr('');
    setDeletingAccount(true);
    try {
      await api.post('/family/acknowledge-rejection');
      await logout();
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not delete the accounts.');
      setDeletingAccount(false);
    }
  };

  if (!data) return <div className="page fade-in"><div className="spinner" /></div>;

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Family portal</span>
          <h1 className="pm-title">Welcome back, {name}</h1>
          <p className="pm-subtitle">
            Everything your children need from school in one place — what needs your attention,
            how they are doing, and every report the school has published.
          </p>
          <div className="pm-chips">
            <span className={`pm-chip ${openAttention.length ? 'is-warning' : 'is-ok'}`}>
              <Icon name={openAttention.length ? 'alert' : 'checkCircle'} size={13} />
              {openAttention.length ? `${openAttention.length} need attention` : 'Nothing needs attention'}
            </span>
            <span className="pm-chip">{children.length} {children.length === 1 ? 'child' : 'children'} linked</span>
          </div>
        </div>
        {openAttention.length > 0 && (
          <div className="pm-hero-actions">
            <button className="btn btn-primary" onClick={() => navigate('/parent/attention-reports')}>
              <Icon name="alert" size={15} /> Review {openAttention.length} report{openAttention.length === 1 ? '' : 's'}
            </button>
          </div>
        )}
      </section>

      <div className="pm-stat-grid">
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="users" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{children.length}</span>
            <span className="pm-stat-label">{children.length === 1 ? 'Child linked' : 'Children linked'}</span>
            <span className="pm-stat-hint">Students on this account</span>
          </div>
        </div>
        <div className={`pm-stat ${openAttention.length ? 'pm-tone-red' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name={openAttention.length ? 'alert' : 'checkCircle'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{openAttention.length}</span>
            <span className="pm-stat-label">Needs attention</span>
            <span className="pm-stat-hint">{openAttention.length ? 'Open reports to review' : 'Nothing open'}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-green">
          <span className="pm-stat-icon"><Icon name="calendar" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{attendanceAvg != null ? `${attendanceAvg}%` : '—'}</span>
            <span className="pm-stat-label">Average attendance</span>
            <span className="pm-stat-hint">Across linked children</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="award" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{cards.length}</span>
            <span className="pm-stat-label">Report cards</span>
            <span className="pm-stat-hint">Published by the school</span>
          </div>
        </div>
      </div>

      {data.pending && (
        <section className="fp-card" style={{ marginBottom: 18 }} role="status">
          <div className="fp-section-head" style={{ marginBottom: 8 }}>
            <div>
              <h2 className="fp-section-title">Application pending review</h2>
              <p className="fp-section-sub">
                {data.pending.studentName ? `Application for ${data.pending.studentName}` : 'Your family application'}
                {data.pending.applicationNumber ? ` · ${data.pending.applicationNumber}` : ''}
              </p>
            </div>
          </div>
          <p style={{ margin: '0 0 8px' }}>
            The school has received this application and will review it soon. Your child will appear in the
            family portal as soon as the application is approved.
            {data.pending.grade ? ` Requested placement: Grade ${data.pending.grade}${data.pending.section ? ` ${data.pending.section}` : ''}.` : ''}
          </p>
          {data.pending.status === 'additional_info_required' && (
            <p style={{ margin: '0 0 8px' }}>
              <strong>Information needed:</strong> {data.pending.message || 'Open the applicant portal to see what the school asked for.'}
            </p>
          )}
          <p className="text-muted" style={{ fontSize: 13, margin: 0 }}>
            The applicant can follow progress and upload documents in the Applicant Portal.
          </p>
        </section>
      )}

      {data.rejection && (
        <section
          className="fp-card"
          style={{ borderColor: 'var(--danger)', marginBottom: 18 }}
          role="alert"
        >
          <div className="fp-section-head" style={{ marginBottom: 8 }}>
            <div>
              <h2 className="fp-section-title">Registration not approved</h2>
              <p className="fp-section-sub">
                {data.rejection.studentName ? `Application for ${data.rejection.studentName}` : 'Your family application'}
                {data.rejection.applicationNumber ? ` · ${data.rejection.applicationNumber}` : ''}
              </p>
            </div>
          </div>
          <p style={{ margin: '0 0 8px' }}>
            <strong>Reason:</strong> {data.rejection.reason}
          </p>
          <p className="text-muted" style={{ fontSize: 13, margin: '0 0 12px' }}>
            The applicant and family accounts remain available only so you can read this notice.
            Click OK to permanently delete both accounts. The application record and this reason stay with the school.
          </p>
          <button
            type="button"
            className="btn btn-danger btn-sm"
            onClick={acknowledgeRejection}
            disabled={deletingAccount}
          >
            {deletingAccount ? 'Deleting accounts...' : 'OK — delete both accounts'}
          </button>
        </section>
      )}

      {err && <div className="alert alert-error">{err}</div>}

      <div className="fp-section-head">
        <div>
          <h2 className="fp-section-title">
            Needs your attention
            {openAttention.length > 0 && <span className="fp-count">{openAttention.length}</span>}
          </h2>
          <p className="fp-section-sub">
            Generated automatically when a child is often absent, falls below the pass mark, drops in grades, or leaves an absence alert unanswered.
          </p>
        </div>
        <button className="fp-link" onClick={() => navigate('/parent/attention-reports')}>
          View all reports →
        </button>
      </div>

      {openAttention.length === 0 ? (
        <div className="fp-card">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true">✅</div>
            <div className="fp-empty-title">Everything looks fine</div>
            <div className="fp-empty-hint">
              No open attention reports right now. The system checks your children every day and adds
              a report here when something needs a conversation at home.
            </div>
          </div>
        </div>
      ) : (
        <div className="fp-grid fp-grid--attention">
          {openAttention.slice(0, 6).map(report => {
            const meta = TYPE_META[report.type] || { label: report.type, icon: '🔔' };
            return (
              <article
                key={report._id}
                className="fp-card fp-card--attention"
                style={{ '--sev-color': SEVERITY_COLOR[report.severity] || 'var(--amber)' }}
              >
                <div className="fp-attention-head">
                  <span className="fp-attention-icon" aria-hidden="true">{meta.icon}</span>
                  <div style={{ minWidth: 0 }}>
                    <div className="fp-attention-title">{meta.label}</div>
                    <div className="fp-attention-child">{report.studentName}</div>
                  </div>
                  <span className={`fp-pill fp-pill--${report.severity || 'watch'}`} style={{ marginLeft: 'auto' }}>
                    {SEVERITY_LABEL[report.severity] || report.severity}
                  </span>
                </div>
                <p className="fp-attention-body">{report.body || report.title}</p>
                <div className="fp-attention-foot">
                  <span className="fp-attention-date">{fmtDate(report.createdAt)}</span>
                  <button className="btn btn-primary btn-sm" onClick={() => navigate('/parent/attention-reports')}>
                    Open report
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      <div className="fp-section-head">
        <div>
          <h2 className="fp-section-title">Your children</h2>
          <p className="fp-section-sub">Latest marks, attendance and subject breakdown.</p>
        </div>
      </div>

      {children.length === 0 ? (
        <div className="fp-card">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true">👨‍👩‍👧</div>
            <div className="fp-empty-title">No children linked yet</div>
            <div className="fp-empty-hint">
              Ask the school office to link your child to this account. Once linked, their marks,
              attendance and reports appear here automatically.
            </div>
          </div>
        </div>
      ) : (
        <div className="fp-grid fp-grid--children">
          {children.map(({ student, rows = [], passMark, evaluationAvg, overallAvg, status, attendanceRate }) => {
            const passed = evaluationAvg != null && evaluationAvg >= passMark;
            return (
              <article className="fp-card" key={student.studentId}>
                <div className="fp-child-head">
                  <div className="fp-child-avatar">{initials(student.firstName, student.lastName)}</div>
                  <div style={{ minWidth: 0 }}>
                    <div className="fp-child-name">{student.firstName} {student.lastName}</div>
                    <div className="fp-child-meta">
                      {student.studentId} · Grade {student.grade}
                      {student.section ? ` · Section ${student.section}` : ''}
                      {student.stream ? ` · ${student.stream}` : ''}
                    </div>
                  </div>
                  <div className="fp-child-score">
                    <b style={{ color: evaluationAvg == null ? 'var(--text-muted)' : passed ? 'var(--accent)' : 'var(--danger)' }}>
                      {evaluationAvg != null ? `${evaluationAvg.toFixed(1)}%` : '—'}
                    </b>
                    <span>{status === 'N/A' ? 'No marks yet' : status} · pass {passMark}</span>
                  </div>
                </div>

                <div className="fp-metric-row">
                  <div className="fp-metric">
                    <b>{attendanceRate != null ? `${attendanceRate}%` : '—'}</b>
                    <span>Attendance</span>
                  </div>
                  <div className="fp-metric">
                    <b>{overallAvg != null ? overallAvg.toFixed(1) : '—'}</b>
                    <span>Overall average</span>
                  </div>
                  <div className="fp-metric">
                    <b>{rows.filter(r => r.evaluated != null).length}</b>
                    <span>Subjects graded</span>
                  </div>
                </div>

                {rows.length === 0 ? (
                  <div className="fp-muted">No subjects are configured for this class yet.</div>
                ) : (
                  <div className="table-wrap">
                    <table className="fp-table">
                      <thead>
                        <tr><th>Subject</th><th>Sem 1</th><th>Sem 2</th><th>Average</th><th>Status</th></tr>
                      </thead>
                      <tbody>
                        {rows.map((row, index) => {
                          const ok = row.evaluated == null ? null : row.evaluated >= passMark;
                          return (
                            <tr key={`${row.name}-${index}`}>
                              <td>{row.name}{row.isEes ? ' ⭐' : ''}</td>
                              <td>{row.sem1 != null ? row.sem1 : '—'}</td>
                              <td>{row.sem2 != null ? row.sem2 : '—'}</td>
                              <td style={{ fontWeight: 700 }}>{row.evaluated != null ? row.evaluated.toFixed(1) : '—'}</td>
                              <td>
                                {ok == null
                                  ? <span className="fp-pill fp-pill--muted">—</span>
                                  : <span className={`fp-pill ${ok ? 'fp-pill--ok' : 'fp-pill--critical'}`}>{ok ? 'Pass' : 'Fail'}</span>}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}

                <div className="fp-row" style={{ marginTop: 14 }}>
                  <button
                    className="fp-link"
                    onClick={() => navigate(`/parent/analytics?student=${encodeURIComponent(student.studentId)}`)}
                  >
                    Subject analytics →
                  </button>
                  <span className="fp-spacer" />
                  <button className="fp-link" onClick={() => navigate('/parent/messages')}>
                    Message school →
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {cards.length > 0 && (
        <>
          <div className="fp-section-head">
            <div>
              <h2 className="fp-section-title">Latest report cards</h2>
              <p className="fp-section-sub">The official record published by the school.</p>
            </div>
            <button className="fp-link" onClick={() => navigate('/parent/reports')}>Open reports →</button>
          </div>
          <div className="fp-grid fp-grid--attention">
            {cards.slice(0, 3).map(card => (
              <article className="fp-card" key={card._id}>
                <div className="fp-attention-head">
                  <span className="fp-attention-icon" aria-hidden="true">🏅</span>
                  <div style={{ minWidth: 0 }}>
                    <div className="fp-attention-title">{card.studentName || card.studentId}</div>
                    <div className="fp-attention-child">
                      {card.academicYear || `Grade ${card.grade}`}
                      {card.semester ? ` · Semester ${card.semester}` : ''}
                    </div>
                  </div>
                  <span className="fp-pill fp-pill--ok" style={{ marginLeft: 'auto' }}>
                    {card.status === 'published' ? 'Published' : 'Draft'}
                  </span>
                </div>
                <div className="fp-attention-foot">
                  <span className="fp-attention-date">{fmtDate(card.publishedAt || card.updatedAt)}</span>
                  <button className="btn btn-ghost btn-sm" onClick={() => navigate('/parent/reports')}>View</button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
