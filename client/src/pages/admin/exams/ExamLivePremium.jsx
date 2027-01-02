import { useState, useEffect, useRef, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import api, { WS_URL } from '../../../api';
import { useAuth } from '../../../context/AuthContext';
import { usePortalBase } from '../../../utils/portal';
import Icon from '../../../components/Icon';
import EvidenceThumb from '../../../components/EvidenceThumb';
import { labelOf, severityOf, severityTone, sourceLabel } from '../../../utils/proctor';
import '../../pages.css';
import './examOversight.css';

function EType({ type }) {
  const sev = severityOf(type);
  const { background, color } = severityTone(sev);
  return <span className="exam-ov-chip" style={{ background, color, borderColor: 'transparent' }}>{labelOf(type)}</span>;
}

function TimelineView({ timeline, loading, onRefresh }) {
  if (loading) return <div className="spinner" />;
  if (timeline.length === 0) return <div className="exam-ov-empty">No proctoring events recorded yet.</div>;
  return (
    <div>
      <div className="exam-ov-panel__header" style={{ padding: '18px 26px' }}>
        <div>
          <h3 className="exam-ov-panel__title" style={{ fontSize: 16 }}>Proctoring Timeline</h3>
          <p className="exam-ov-panel__subtitle">Chronological audit trail across all sessions</p>
        </div>
        <button className="exam-ov-btn" onClick={onRefresh}><Icon name="refresh" size={14} /> Refresh</button>
      </div>
      <div className="exam-ov-list">
        {timeline.map((ev, idx) => (
          <div className="exam-ov-list__item" key={idx}>
            <div className="exam-ov-card__item-text">
              <span className="exam-ov-card__item-title">{ev.name || ev.studentId} · {labelOf(ev.type)}</span>
              <span className="exam-ov-card__item-sub">{ev.studentId}{ev.grade ? ` · Grade ${ev.grade}` : ''}{ev.section ? ` · Sec ${ev.section}` : ''} · {sourceLabel(ev.source)} · {ev.at ? new Date(ev.at).toLocaleString() : '—'}</span>
              {(ev.detail || ev.note) && <span className="exam-ov-card__item-sub">{ev.detail || ev.note}</span>}
              {ev.evidenceUrl && <span style={{ marginTop: 6 }}><EvidenceThumb url={ev.evidenceUrl} /></span>}
            </div>
            <EType type={ev.type} />
          </div>
        ))}
      </div>
    </div>
  );
}

export default function ExamLivePremium() {
  const { examId } = useParams();
  const { session: authSession } = useAuth();
  const base = usePortalBase();
  const [exam, setExam] = useState(null);
  const [board, setBoard] = useState([]);
  const [counts, setCounts] = useState({ total: 0, inProgress: 0, submitted: 0, withViolations: 0 });
  const [loading, setLoading] = useState(true);
  const [lastSync, setLastSync] = useState(null);
  const [toast, setToast] = useState(null);
  const [online, setOnline] = useState(false);
  const [tab, setTab] = useState('board');
  const [timeline, setTimeline] = useState([]);
  const [timelineLoading, setTimelineLoading] = useState(false);

  const wsRef = useRef(null);
  const toastTimer = useRef(null);
  const examLoaded = useRef(false);

  const showToast = useCallback((msg, kind = 'alert') => {
    setToast({ msg, kind });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 6000);
  }, []);

  const fetchLive = useCallback(() => {
    api.get(`/admin/exams/${examId}/live`, { silent: true })
      .then(res => {
        examLoaded.current = true;
        setExam(res.data.exam);
        setBoard(res.data.board || []);
        setCounts(res.data.counts || {});
        setLastSync(new Date());
      })
      .catch(e => {
        if (!examLoaded.current && e.response?.status === 404) setExam({ notFound: true });
      })
      .finally(() => setLoading(false));
  }, [examId]);

  useEffect(() => {
    fetchLive();
    const iv = setInterval(fetchLive, 4000);
    return () => clearInterval(iv);
  }, [fetchLive]);

  useEffect(() => {
    const token = localStorage.getItem('token') || authSession?.token || '';
    const ws = new WebSocket(`${WS_URL}?token=${token}&portal=admin`);
    wsRef.current = ws;
    ws.onopen = () => setOnline(true);
    ws.onclose = () => setOnline(false);
    ws.onerror = () => setOnline(false);
    ws.onmessage = (e) => {
      try {
        const msg = JSON.parse(e.data);
        if (msg.type === 'cheat_alert' && msg.examId === examId) {
          showToast(
            `${msg.studentId} — ${labelOf(msg.event)} (violation #${msg.flags}${msg.score != null ? ' · score ' + msg.score + '%' : ''})`,
            'alert'
          );
          fetchLive();
        } else if (msg.type === 'exam_live_update' && msg.examId === examId) {
          fetchLive();
        }
      } catch {}
    };
    return () => { try { ws.close(); } catch {} };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [examId, fetchLive, showToast]);

  const fetchTimeline = useCallback(() => {
    setTimelineLoading(true);
    api.get(`/admin/exams/${examId}/proctor-report`)
      .then(res => {
        const events = (res.data.sessions || []).flatMap(s => (s.events || []).map(ev => ({ ...ev, name: s.name, studentId: s.studentId, grade: s.grade, section: s.section, sessionId: s.sessionId })));
        events.sort((a, b) => new Date(b.at) - new Date(a.at));
        setTimeline(events);
      })
      .catch(() => setTimeline([]))
      .finally(() => setTimelineLoading(false));
  }, [examId]);

  const flagSession = async (row) => {
    if (!window.confirm(`Flag ${row.studentName || row.studentId} for a live-displayed violation?`)) return;
    try {
      await api.post(`/admin/exams/${examId}/live/flag`, { sessionId: row.sessionId, note: 'flagged by invigilator' });
      showToast(`Flagged ${row.studentName || row.studentId} — discipline evidence added`, 'ok');
      fetchLive();
    } catch (e) {
      alert(e.response?.data?.error || 'Failed to flag.');
    }
  };

  if (loading) return <div className="exam-ov-page"><div className="spinner" /></div>;
  if (exam?.notFound) return <div className="exam-ov-page"><div className="exam-ov-empty">Exam not found.</div></div>;
  if (!exam) return <div className="exam-ov-page"><div className="exam-ov-empty">Failed to load live monitor.</div></div>;

  const severity = row => row.cheatFlags === 0 ? 'ok' : row.cheatFlags <= 3 ? 'warn' : 'danger';

  return (
    <div className="exam-ov-page">
      {toast && (
        <div style={{
          position: 'fixed', top: 18, right: 18, zIndex: 9999, maxWidth: 380,
          padding: '14px 20px', borderRadius: 999, boxShadow: '0 20px 40px rgba(0,0,0,.5)',
          background: toast.kind === 'ok' ? 'linear-gradient(90deg, rgba(16,185,129,.95), rgba(5,150,105,.95))' : 'linear-gradient(90deg, rgba(239,68,68,.95), rgba(220,38,38,.95))',
          color: '#fff', fontSize: 13, fontWeight: 600, display: 'flex', alignItems: 'center', gap: 10
        }}>
          <Icon name={toast.kind === 'ok' ? 'check' : 'shield'} size={16} /> {toast.msg}
        </div>
      )}

      <header className="exam-ov-hero">
        <div className="exam-ov-hero__content">
          <span className="exam-ov-kicker">Live Proctoring</span>
          <h1 className="exam-ov-hero__title">Exam Live Monitor</h1>
          <p className="exam-ov-hero__subtitle">
            {exam.title} · Grade {exam.gradeLevel} · {exam.durationMinutes} min · Status: {exam.status}
            {lastSync && <span> · Updated {lastSync.toLocaleTimeString()}</span>}
          </p>
          <div className="exam-ov-hero__meta">
            <div className="exam-ov-meta-pill">
              <span className="exam-ov-meta-pill__label">Connection</span>
              <span className="exam-ov-meta-pill__value">{online ? 'Real-time connected' : 'Reconnecting...'}</span>
            </div>
          </div>
        </div>
        <div className="exam-ov-actions">
          <Link to={`${base}/exams`} className="exam-ov-btn"><Icon name="arrowLeft" size={14} /> Back to Exams</Link>
          <button className="exam-ov-btn" onClick={fetchLive}><Icon name="refresh" size={14} /> Refresh</button>
        </div>
      </header>

      <section className="exam-ov-stats">
        <article className="exam-ov-stat">
          <span className="exam-ov-stat__label">Total Sessions</span>
          <span className="exam-ov-stat__value">{counts.total}</span>
          <span className="exam-ov-stat__detail">Students assigned to this exam</span>
        </article>
        <article className="exam-ov-stat">
          <span className="exam-ov-stat__label">In Progress</span>
          <span className="exam-ov-stat__value" style={{ color: '#60a5fa' }}>{counts.inProgress}</span>
          <span className="exam-ov-stat__detail">Actively writing</span>
        </article>
        <article className="exam-ov-stat">
          <span className="exam-ov-stat__label">Submitted</span>
          <span className="exam-ov-stat__value" style={{ color: '#34d399' }}>{counts.submitted}</span>
          <span className="exam-ov-stat__detail">Completed submissions</span>
        </article>
        <article className="exam-ov-stat">
          <span className="exam-ov-stat__label">With Violations</span>
          <span className="exam-ov-stat__value" style={{ color: counts.withViolations ? '#f87171' : 'var(--text-muted)' }}>{counts.withViolations}</span>
          <span className="exam-ov-stat__detail">Require review</span>
        </article>
      </section>

      <nav className="exam-ov-tabs">
        <button className={`exam-ov-tab ${tab === 'board' ? 'is-active' : ''}`} onClick={() => setTab('board')}><Icon name="users" size={14} /> Live Board</button>
        <button className={`exam-ov-tab ${tab === 'timeline' ? 'is-active' : ''}`} onClick={() => { setTab('timeline'); fetchTimeline(); }}><Icon name="fileText" size={14} /> Proctoring Timeline</button>
      </nav>

      <section className="exam-ov-panel">
        {tab === 'timeline' ? (
          <TimelineView timeline={timeline} loading={timelineLoading} onRefresh={fetchTimeline} />
        ) : board.length === 0 ? (
          <div className="exam-ov-empty">No students have started this exam yet. Scores update live as they answer.</div>
        ) : (
          <div className="exam-ov-table-wrap">
            <table className="exam-ov-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Status</th>
                  <th>Live Score</th>
                  <th>Answered</th>
                  <th>Elapsed</th>
                  <th>Calculator</th>
                  <th>Violations</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {board.map(row => {
                  const sev = severity(row);
                  return (
                    <tr key={row.sessionId} style={{ background: sev === 'danger' ? 'rgba(239,68,68,.08)' : sev === 'warn' ? 'rgba(245,158,11,.06)' : 'none' }}>
                      <td>
                        <div className="exam-ov-table__title">{row.studentName || row.studentId}</div>
                        <div className="exam-ov-table__sub">{row.studentId}{row.grade ? ` · Grade ${row.grade}` : ''}{row.section ? ` · Sec ${row.section}` : ''}</div>
                      </td>
                      <td>{row.status === 'in_progress' ? <span className="exam-ov-chip exam-ov-chip--green">LIVE</span> : <span className="exam-ov-chip exam-ov-chip--gray">Submitted</span>}</td>
                      <td>
                        {row.total > 0 ? (
                          <div>
                            <span style={{ fontWeight: 800, fontSize: 16, color: row.score >= 50 ? '#34d399' : '#f87171' }}>{row.score}%</span>
                            <span className="exam-ov-table__sub">  {row.earned}/{row.total} pts</span>
                          </div>
                        ) : <span className="exam-ov-table__sub">—</span>}
                      </td>
                      <td><span style={{ fontWeight: 600 }}>{row.answered}</span> / {row.total}</td>
                      <td className="exam-ov-table__sub">{row.elapsed || '—'}</td>
                      <td>
                        {row.calculatorUnlocked ? <span className="exam-ov-chip exam-ov-chip--amber">Unlocked ({row.calculatorUnlocks || 0})</span> : <span className="exam-ov-chip exam-ov-chip--gray">Locked</span>}
                      </td>
                      <td>
                        <span className={`exam-ov-chip ${row.cheatFlags > 3 ? 'exam-ov-chip--red' : row.cheatFlags > 0 ? 'exam-ov-chip--amber' : 'exam-ov-chip--green'}`}>
                          {row.cheatFlags || 0} {row.cheatFlags === 1 ? 'flag' : 'flags'}
                        </span>
                        {(row.cheatEvents || []).filter((ev) => ev.evidenceUrl).slice(-1).map((ev, i) => (
                          <div key={`ev-${i}`} style={{ marginTop: 6 }}>
                            <EvidenceThumb url={ev.evidenceUrl} />
                          </div>
                        ))}
                      </td>
                      <td><button className="exam-ov-btn" onClick={() => flagSession(row)}><Icon name="shield" size={14} /> Flag</button></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
