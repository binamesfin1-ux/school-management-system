import { useEffect, useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

function fmtDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric'
  });
}

function fmtDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit'
  });
}

function requestTone(status) {
  if (status === 'approved') return 'green';
  if (status === 'rejected') return 'red';
  return 'amber';
}

export default function ParentAbsence() {
  const [requests, setRequests] = useState([]);
  const [alerts, setAlerts] = useState([]);
  const [drafts, setDrafts] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busyId, setBusyId] = useState('');

  const loadAlerts = () => api.get('/absence/attendance-alerts')
    .then((res) => setAlerts(res.data.alerts || []))
    .catch(() => setError('Could not load attendance alerts.'));

  const loadRequests = () => api.get('/absence/family')
    .then((res) => setRequests(res.data.requests || []))
    .catch(() => setError('Could not load leave and absence requests.'));

  useEffect(() => {
    Promise.all([loadRequests(), loadAlerts()]).finally(() => setLoading(false));
  }, []);

  const acknowledge = async (id) => {
    setBusyId(id);
    setError('');
    try {
      await api.post(`/absence/attendance-alerts/${id}/acknowledge`, { reason: drafts[id] || '' });
      setDrafts((d) => ({ ...d, [id]: '' }));
      loadAlerts();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not acknowledge this alert.');
    }
    setBusyId('');
  };

  const decision = async (id, value) => {
    setBusyId(id);
    setError('');
    try {
      await api.post(`/absence/${id}/parent-decision`, { decision: value });
      loadRequests();
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save your decision.');
    }
    setBusyId('');
  };

  const pendingAlerts = useMemo(() => alerts.filter(a => !a.acknowledged).length, [alerts]);
  const pendingRequests = useMemo(() => requests.filter(r => r.status === 'pending').length, [requests]);
  const acknowledged = alerts.length - pendingAlerts;

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Family logistics</span>
          <h1 className="pm-title">Leave &amp; absence</h1>
          <p className="pm-subtitle">
            Acknowledge the days your child was marked absent or late, and review every leave
            request before the school makes its final decision.
          </p>
          <div className="pm-chips">
            <span className="pm-chip is-accent"><Icon name="calendar" size={13} />{alerts.length} attendance alerts</span>
            <span className="pm-chip">{requests.length} leave requests</span>
          </div>
        </div>
      </section>

      <div className="pm-stat-grid">
        <div className={`pm-stat ${pendingAlerts ? 'pm-tone-amber' : 'pm-tone-green'}`}>
          <span className="pm-stat-icon"><Icon name={pendingAlerts ? 'bell' : 'checkCircle'} size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{pendingAlerts}</span>
            <span className="pm-stat-label">Alerts to answer</span>
            <span className="pm-stat-hint">{pendingAlerts ? 'The school is waiting' : 'All alerts answered'}</span>
          </div>
        </div>
        <div className="pm-stat pm-tone-green">
          <span className="pm-stat-icon"><Icon name="check" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{acknowledged}</span>
            <span className="pm-stat-label">Alerts acknowledged</span>
            <span className="pm-stat-hint">Already seen by you</span>
          </div>
        </div>
        <div className={`pm-stat ${pendingRequests ? 'pm-tone-violet' : 'pm-tone-blue'}`}>
          <span className="pm-stat-icon"><Icon name="listChecks" size={18} /></span>
          <div className="pm-stat-body">
            <span className="pm-stat-value">{pendingRequests}</span>
            <span className="pm-stat-label">Requests awaiting you</span>
            <span className="pm-stat-hint">{pendingRequests ? 'Approve or decline' : 'Nothing pending'}</span>
          </div>
        </div>
      </div>

      {error && <div className="pm-alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>}

      {loading ? (
        <div className="pm-grid cols-2">
          <div className="pm-skeleton" style={{ height: 240 }} />
          <div className="pm-skeleton" style={{ height: 240 }} />
        </div>
      ) : (
        <div className="pm-grid cols-2">
          <section className="pm-panel">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Attendance</span>
                <h2 className="pm-panel-title">Alerts from school</h2>
                <p className="pm-panel-sub">
                  When your child is marked absent or late, the alert appears here. Add a reason
                  if you have one.
                </p>
              </div>
              <span className={`pm-count-pill ${pendingAlerts ? 'has-items' : 'is-clear'}`}>
                {pendingAlerts ? `${pendingAlerts} open` : 'Clear'}
              </span>
            </div>

            {alerts.length === 0 ? (
              <div className="pm-empty">
                <span className="pm-empty-icon"><Icon name="checkCircle" size={18} /></span>
                <div>
                  <strong>No attendance alerts</strong>
                  <p>Your children have no recorded absences or late arrivals to answer.</p>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {alerts.map((a) => (
                  <article key={a._id} className="pm-card" style={{ '--pm-tone': a.acknowledged ? 'var(--success)' : 'var(--danger)' }}>
                    <div className="pm-card-top">
                      <div className="fp-child-head">
                        <span className="pm-card-icon"><Icon name={a.acknowledged ? 'checkCircle' : 'calendarOff'} size={17} /></span>
                        <div>
                          <div className="pm-card-title">{a.studentName}</div>
                          <div className="pm-muted">{fmtDate(a.date)}</div>
                        </div>
                      </div>
                      <div className="pm-row-side">
                        <span className={`pm-badge ${a.status === 'late' ? 'amber' : 'red'}`}>
                          {a.status === 'late' ? 'Late' : 'Absent'}
                        </span>
                        {a.acknowledged
                          ? <span className="pm-badge green">Acknowledged</span>
                          : <span className="pm-badge amber">Needs reply</span>}
                      </div>
                    </div>

                    {a.reason && <div className="pm-muted">School note: {a.reason}</div>}

                    {a.acknowledged ? (
                      <div className="pm-muted">
                        You acknowledged on {fmtDateTime(a.acknowledgedAt)}
                        {a.parentReason ? ` - Your reason: ${a.parentReason}` : ''}
                      </div>
                    ) : (
                      <div className="pm-form-actions">
                        <input
                          value={drafts[a._id] || ''}
                          onChange={(e) => setDrafts((d) => ({ ...d, [a._id]: e.target.value }))}
                          placeholder="Reason (optional)"
                          style={{ flex: '1 1 200px' }}
                          maxLength={500}
                          aria-label={`Reason for ${a.studentName}`}
                        />
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => acknowledge(a._id)}
                          disabled={busyId === a._id}
                        >
                          {busyId === a._id ? 'Saving...' : 'Acknowledge'}
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>

          <section className="pm-panel">
            <div className="pm-panel-head">
              <div>
                <span className="pm-panel-kicker">Leave</span>
                <h2 className="pm-panel-title">Leave &amp; absence requests</h2>
                <p className="pm-panel-sub">
                  Leave your child requested. Approve or decline it; the school makes the final decision.
                </p>
              </div>
              <span className={`pm-count-pill ${pendingRequests ? 'has-items' : 'is-clear'}`}>
                {pendingRequests ? `${pendingRequests} pending` : 'Clear'}
              </span>
            </div>

            {requests.length === 0 ? (
              <div className="pm-empty">
                <span className="pm-empty-icon"><Icon name="calendar" size={18} /></span>
                <div>
                  <strong>No leave requests</strong>
                  <p>Requests your child creates will appear here for your review.</p>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {requests.map((r) => (
                  <article key={r._id} className="pm-card" style={{ '--pm-tone': r.status === 'rejected' ? 'var(--danger)' : r.status === 'approved' ? 'var(--success)' : 'var(--amber)' }}>
                    <div className="pm-card-top">
                      <div className="fp-child-head">
                        <span className="pm-card-icon"><Icon name="calendar" size={17} /></span>
                        <div>
                          <div className="pm-card-title">{r.studentName}</div>
                          <div className="pm-muted">
                            {r.requestTypeLabel || r.type}
                            {r.reasonCategoryLabel ? ` - ${r.reasonCategoryLabel}` : ''}
                          </div>
                        </div>
                      </div>
                      <span className={`pm-badge ${requestTone(r.status)}`}>
                        {String(r.status || '').replace(/_/g, ' ')}
                      </span>
                    </div>

                    <div className="pm-card-facts">
                      <div className="pm-card-fact">
                        <span>Dates</span>
                        <span>
                          {fmtDate(r.fromDate)}
                          {r.toDate && r.toDate !== r.fromDate ? ` - ${fmtDate(r.toDate)}` : ''}
                        </span>
                      </div>
                    </div>

                    {r.reason && <div className="pm-muted">{r.reason}</div>}

                    {r.status === 'pending' && (
                      <div className="pm-form-actions">
                        <button
                          className="btn btn-success btn-sm"
                          onClick={() => decision(r._id, 'approve')}
                          disabled={busyId === r._id}
                        >
                          <Icon name="check" size={13} /> Approve
                        </button>
                        <button
                          className="btn btn-danger btn-sm"
                          onClick={() => decision(r._id, 'reject')}
                          disabled={busyId === r._id}
                        >
                          <Icon name="x" size={13} /> Decline
                        </button>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
