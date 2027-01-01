import { useEffect, useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

const TYPE_META = {
  frequent_absence: { label: 'Frequent absences', icon: '📋', hint: 'Your child is missing lessons often.' },
  low_marks: { label: 'Low marks', icon: '📉', hint: 'The average is below the school pass mark.' },
  grade_decline: { label: 'Grade decline', icon: '📊', hint: 'Results dropped compared with the last semester.' },
  unacknowledged_absence: { label: 'Unanswered absence alert', icon: '🔔', hint: 'The school is waiting for your reply.' }
};

const SEVERITY_LABEL = { watch: 'Watch', high: 'High', critical: 'Critical' };
const SEVERITY_COLOR = { watch: 'var(--amber)', high: '#f97316', critical: 'var(--danger)' };
const SEVERITY_ORDER = { critical: 0, high: 1, watch: 2 };

function fmtDate(value, withTime = false) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString(undefined, withTime
    ? { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }
    : { day: 'numeric', month: 'short', year: 'numeric' });
}

function isOpen(report) {
  return report.status !== 'acknowledged' && report.status !== 'dismissed' && report.status !== 'resolved';
}

function triggerText(trigger) {
  const value = trigger.value;
  const shown = typeof value === 'number' ? `${Math.round(value * 100) / 100}` : value;
  return `${trigger.label}: ${shown}`;
}

export default function ParentAttentionReports() {
  const navigate = useNavigate();
  const [reports, setReports] = useState([]);
  const [children, setChildren] = useState([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [busyId, setBusyId] = useState('');
  const [childFilter, setChildFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('open');
  const [severityFilter, setSeverityFilter] = useState('all');

  const load = () => {
    setLoading(true);
    Promise.all([
      api.get('/family/attention-reports').then(r => setReports(r.data.reports || [])).catch(() => setReports([])),
      api.get('/family/children').then(r => {
        setChildren((r.data.children || []).map(c => c.student).filter(Boolean));
      }).catch(() => setChildren([]))
    ]).finally(() => setLoading(false));
  };

  useEffect(load, []);

  const acknowledge = async (id) => {
    setBusyId(id);
    setErr('');
    try {
      await api.post(`/family/attention-reports/${id}/acknowledge`);
      setReports(prev => prev.map(r => (
        r._id === id
          ? { ...r, status: 'acknowledged', acknowledgedAt: new Date().toISOString() }
          : r
      )));
    } catch (e) {
      setErr(e.response?.data?.error || 'Could not acknowledge this report.');
    }
    setBusyId('');
  };

  const filtered = useMemo(() => {
    return reports
      .filter(r => (childFilter === 'all' ? true : r.studentId === childFilter))
      .filter(r => {
        if (statusFilter === 'open') return isOpen(r);
        if (statusFilter === 'acknowledged') return r.status === 'acknowledged';
        return true;
      })
      .filter(r => (severityFilter === 'all' ? true : r.severity === severityFilter))
      .sort((a, b) => {
        const sev = (SEVERITY_ORDER[a.severity] ?? 3) - (SEVERITY_ORDER[b.severity] ?? 3);
        if (sev !== 0) return sev;
        return new Date(b.createdAt || 0) - new Date(a.createdAt || 0);
      });
  }, [reports, childFilter, statusFilter, severityFilter]);

  const openCount = reports.filter(isOpen).length;
  const criticalCount = reports.filter(r => isOpen(r) && r.severity === 'critical').length;
  const acknowledgedCount = reports.filter(r => r.status === 'acknowledged').length;

  const grouped = useMemo(() => {
    const map = new Map();
    for (const report of filtered) {
      if (!map.has(report.studentId)) map.set(report.studentId, []);
      map.get(report.studentId).push(report);
    }
    return [...map.entries()];
  }, [filtered]);

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Automatic reports</span>
          <h1 className="pm-title">Attention reports</h1>
          <p className="pm-subtitle">
            The school system checks attendance and marks every day. When a child needs support,
            a report appears here with what happened and what you can do next — no request needed.
          </p>
          <div className="pm-chips">
            <span className={`pm-chip ${openCount ? 'is-warning' : 'is-ok'}`}>
              <Icon name={openCount ? 'alert' : 'checkCircle'} size={13} />
              {openCount ? `${openCount} open` : 'All reviewed'}
            </span>
            <span className="pm-chip">{children.length} {children.length === 1 ? 'child' : 'children'} linked</span>
          </div>
        </div>
      </section>

      <div className="pm-stat-grid">
        <div className={`pm-stat ${openCount ? 'pm-tone-red' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name={openCount ? 'alert' : 'checkCircle'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{openCount}</span>
            <span className="pm-stat-label">Open reports</span>
            <span className="pm-stat-hint">{openCount ? 'Need your reply' : 'Everything reviewed'}</span>
          </div>
        </div>
        <div className={`pm-stat ${criticalCount ? 'pm-tone-red' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name="alertTriangle" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{criticalCount}</span>
            <span className="pm-stat-label">Critical</span>
            <span className="pm-stat-hint">Highest severity</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-blue">
          <span className="pm-stat-icon"><Icon name="checkCircle" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{acknowledgedCount}</span>
            <span className="pm-stat-label">Acknowledged</span>
            <span className="pm-stat-hint">Already seen by you</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-violet">
          <span className="pm-stat-icon"><Icon name="users" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{children.length}</span>
            <span className="pm-stat-label">{children.length === 1 ? 'Child linked' : 'Children linked'}</span>
            <span className="pm-stat-hint">Students on this account</span>
          </div>
        </div>
      </div>

      {err && <div className="alert alert-error">{err}</div>}

      <div className="fp-toolbar">
        <div className="fp-tabs" role="tablist" aria-label="Report status">
          {[
            { key: 'open', label: `Open${openCount ? ` (${openCount})` : ''}` },
            { key: 'acknowledged', label: 'Acknowledged' },
            { key: 'all', label: 'All' }
          ].map(tab => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={statusFilter === tab.key}
              className={`fp-tab${statusFilter === tab.key ? ' is-active' : ''}`}
              onClick={() => setStatusFilter(tab.key)}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {children.length > 1 && (
          <select value={childFilter} onChange={e => setChildFilter(e.target.value)} aria-label="Filter by child">
            <option value="all">All children</option>
            {children.map(c => (
              <option key={c.studentId} value={c.studentId}>{c.firstName} {c.lastName}</option>
            ))}
          </select>
        )}

        <select value={severityFilter} onChange={e => setSeverityFilter(e.target.value)} aria-label="Filter by severity">
          <option value="all">All severities</option>
          <option value="critical">Critical</option>
          <option value="high">High</option>
          <option value="watch">Watch</option>
        </select>

        <span className="fp-spacer" />
        <button className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
          {loading ? 'Refreshing…' : 'Refresh'}
        </button>
      </div>

      {loading ? (
        <div className="fp-grid fp-grid--attention">
          <div className="fp-skeleton" />
          <div className="fp-skeleton" />
          <div className="fp-skeleton" />
        </div>
      ) : filtered.length === 0 ? (
        <div className="fp-card">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true">✅</div>
            <div className="fp-empty-title">
              {reports.length === 0 ? 'Everything looks fine' : 'Nothing matches these filters'}
            </div>
            <div className="fp-empty-hint">
              {reports.length === 0
                ? 'No attention reports for your children right now. Reports appear automatically when the school records frequent absence, low marks or a grade drop.'
                : 'Try switching the status or severity filter to see earlier reports.'}
            </div>
          </div>
        </div>
      ) : (
        grouped.map(([studentId, childReports]) => {
          const child = children.find(c => c.studentId === studentId);
          const childOpen = childReports.filter(isOpen).length;
          return (
            <section key={studentId} style={{ marginBottom: 24 }}>
              <div className="fp-section-head" style={{ marginTop: 0 }}>
                <div className="fp-child-head">
                  <div className="fp-child-avatar">
                    {(child?.firstName?.[0] || '?').toUpperCase()}{(child?.lastName?.[0] || '').toUpperCase()}
                  </div>
                  <div>
                    <h2 className="fp-section-title" style={{ fontSize: 15.5 }}>
                      {child ? `${child.firstName} ${child.lastName}` : studentId}
                      {childOpen > 0 && <span className="fp-count">{childOpen}</span>}
                    </h2>
                    <p className="fp-section-sub">
                      {studentId}
                      {child ? ` · Grade ${child.grade}${child.section ? ` · Section ${child.section}` : ''}` : ''}
                    </p>
                  </div>
                </div>
                <button className="fp-link" onClick={() => navigate(`/parent/analytics?student=${encodeURIComponent(studentId)}`)}>
                  Subject analytics →
                </button>
              </div>

              <div className="fp-grid fp-grid--attention">
                {childReports.map(report => {
                  const meta = TYPE_META[report.type] || { label: report.type, icon: '🔔', hint: '' };
                  const open = isOpen(report);
                  return (
                    <article
                      key={report._id}
                      className="fp-card fp-card--attention"
                      style={{ '--sev-color': open ? (SEVERITY_COLOR[report.severity] || 'var(--amber)') : 'var(--divider)' }}
                    >
                      <div className="fp-attention-head">
                        <span className="fp-attention-icon" aria-hidden="true">{meta.icon}</span>
                        <div style={{ minWidth: 0 }}>
                          <div className="fp-attention-title">{meta.label}</div>
                          <div className="fp-attention-child">
                            Semester {report.semester}{report.academicYear ? ` · ${report.academicYear}` : ''}
                          </div>
                        </div>
                        <span
                          className={`fp-pill ${open
                            ? `fp-pill--${report.severity || 'watch'}`
                            : report.status === 'resolved' ? 'fp-pill--muted' : 'fp-pill--ok'}`}
                          style={{ marginLeft: 'auto' }}
                        >
                          {open
                            ? (SEVERITY_LABEL[report.severity] || report.severity)
                            : report.status === 'resolved' ? 'Resolved' : 'Acknowledged'}
                        </span>
                      </div>

                      <p className="fp-attention-body">{report.body || report.title || meta.hint}</p>

                      {Array.isArray(report.triggers) && report.triggers.length > 0 && (
                        <div className="fp-triggers">
                          {report.triggers.map((trigger, index) => (
                            <span className="fp-trigger" key={`${trigger.kind || 'trigger'}-${index}`}>
                              {triggerText(trigger)}
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="fp-attention-foot">
                        <span className="fp-attention-date">
                          {open
                            ? `Raised ${fmtDate(report.createdAt)}`
                            : `${report.status === 'resolved' ? 'Resolved' : 'Acknowledged'} ${fmtDate(report.status === 'resolved' ? (report.resolvedAt || report.updatedAt) : (report.acknowledgedAt || report.createdAt))}`}
                        </span>
                        {open ? (
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => acknowledge(report._id)}
                            disabled={busyId === report._id}
                          >
                            {busyId === report._id ? 'Saving…' : 'Acknowledge'}
                          </button>
                        ) : (
                          <span className="fp-pill fp-pill--muted">
                            {report.status === 'resolved' ? 'Closed' : 'Seen'}
                          </span>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            </section>
          );
        })
      )}

      <div className="fp-card" style={{ marginTop: 8 }}>
        <div className="fp-row">
          <span className="fp-attention-icon" aria-hidden="true" style={{ '--sev-color': 'var(--primary)' }}>💬</span>
          <div style={{ minWidth: 0 }}>
            <div className="fp-attention-title">Need to talk to the school?</div>
            <div className="fp-muted">
              Acknowledging a report tells the school you have seen it. Use Messages to reply, or Leave &amp; Absence to explain an absence.
            </div>
          </div>
          <span className="fp-spacer" />
          <button className="btn btn-ghost btn-sm" onClick={() => navigate('/parent/messages')}>Open messages</button>
        </div>
      </div>
    </div>
  );
}
