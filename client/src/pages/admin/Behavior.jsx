import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';

export default function Behavior() {
  const [students, setStudents] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [tab, setTab] = useState('overview');
  // ?studentId= lets the merged Students roster deep-link straight into this
  // student's behavior record (item 1).
  const [searchParams] = useSearchParams();

  useEffect(() => {
    api.get('/admin/students').then(res => {
      const list = res.data.students || [];
      setStudents(list);
      const pre = searchParams.get('studentId');
      if (pre) {
        const hit = list.find(s => s._id === pre || s.studentId === pre);
        if (hit) selectStudent(hit._id);
      }
    }).catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectStudent = (id) => {
    setSelectedId(id);
    if (!id) { setData(null); return; }
    setLoading(true);
    api.get(`/admin/behavior`, { params: { studentId: id } }).then(res => {
      setData(res.data);
    }).catch(() => {}).finally(() => setLoading(false));
  };

  const totalImpact = data?.events?.reduce((sum, e) => sum + (e.impactScore || 0), 0) || 0;
  const riskClass = totalImpact >= 5 ? 'risk-critical' : totalImpact >= 2 ? 'risk-high' : totalImpact >= 0 ? 'risk-watch' : 'risk-safe';

  const eventIcon = (type) => {
    if (type === 'violation' || type === 'cheat') return '⚠';
    if (type === 'warning') return '🔔';
    if (type === 'positive' || type === 'good') return '✓';
    return '•';
  };

  const levelColor = (level) => {
    if (level === 'Final' || level === 'Admin Action') return 'tag-red';
    if (level === 'Strict') return 'tag-amber';
    return 'tag-blue';
  };

  const tabs = [
    { key: 'overview', label: 'Overview' },
    { key: 'timeline', label: 'Timeline' },
    { key: 'warnings', label: 'Warnings' },
    { key: 'exams', label: 'Exam History' },
    { key: 'chats', label: 'Flagged Chats' }
  ];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1 className="page-title">Student Behavior</h1>
          <p className="text-muted">Track incidents, warnings, and risk levels</p>
        </div>
      </div>

      <div className="glass panel mb-4">
        <div className="panel-title flex items-center gap-2">
          <Icon name="shield" size={18} />
          Select Student
        </div>
        <div className="filters">
          <select value={selectedId} onChange={e => selectStudent(e.target.value)} style={{ minWidth: 280 }}>
            <option value="">Select a student</option>
            {students.map(s => (
              <option key={s._id} value={s._id}>{s.firstName} {s.lastName} ({s.studentId})</option>
            ))}
          </select>
        </div>
      </div>

      {loading && <div className="spinner" />}

      {!loading && data && (
        <>
          <div className="flex gap-2 mb-4" style={{ flexWrap: 'wrap' }}>
            {tabs.map(t => (
              <button key={t.key} className={`btn btn-sm ${tab === t.key ? 'btn-primary' : 'btn-ghost'}`} onClick={() => setTab(t.key)}>{t.label}</button>
            ))}
          </div>

          {tab === 'overview' && (
            <div className="stat-cards">
              <div className="glass stat-card">
                <div className="stat-label">Behavior Impact</div>
                <div className={`stat-value ${riskClass}`}>{totalImpact}</div>
              </div>
              <div className="glass stat-card">
                <div className="stat-label">Events</div>
                <div className="stat-value">{data.events?.length || 0}</div>
              </div>
              <div className="glass stat-card">
                <div className="stat-label">Warnings</div>
                <div className="stat-value" style={{ color: (data.warnings?.length || 0) > 0 ? 'var(--danger)' : 'var(--text-main)' }}>{data.warnings?.length || 0}</div>
              </div>
              <div className="glass stat-card">
                <div className="stat-label">Flagged Chats</div>
                <div className="stat-value" style={{ color: (data.flaggedChats?.length || 0) > 0 ? 'var(--amber)' : 'var(--text-main)' }}>{data.flaggedChats?.length || 0}</div>
              </div>
            </div>
          )}

          {tab === 'timeline' && (
            <div className="glass panel">
              {(!data.events || data.events.length === 0) ? <div className="empty">No events.</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {data.events.map((ev, i) => (
                    <div key={i} className="glass" style={{ padding: 14, display: 'flex', gap: 12, alignItems: 'flex-start' }}>
                      <span style={{ fontSize: 18, width: 28, textAlign: 'center' }}>{eventIcon(ev.eventType)}</span>
                      <div style={{ flex: 1 }}>
                        <div className="flex justify-between items-center">
                          <span style={{ fontWeight: 600, fontSize: 14 }}>{ev.eventType}</span>
                          <span className={ev.impactScore > 0 ? 'risk-high' : 'risk-safe'} style={{ fontSize: 13 }}>{ev.impactScore > 0 ? '+' : ''}{ev.impactScore}</span>
                        </div>
                        {ev.description && <p className="text-muted" style={{ fontSize: 13, marginTop: 4 }}>{ev.description}</p>}
                        <span className="text-muted" style={{ fontSize: 12 }}>{new Date(ev.createdAt).toLocaleString()}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'warnings' && (
            <div className="glass panel">
              {(!data.warnings || data.warnings.length === 0) ? <div className="empty">No warnings.</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {data.warnings.map((w, i) => (
                    <div key={i} className="glass" style={{ padding: 14, borderLeft: `3px solid ${w.level === 'Final' || w.level === 'Admin Action' ? 'var(--danger)' : w.level === 'Strict' ? 'var(--amber)' : 'var(--primary)'}` }}>
                      <div className="flex justify-between items-center">
                        <span className={`tag ${levelColor(w.level)}`}>{w.level}</span>
                        <span className="text-muted" style={{ fontSize: 12 }}>{new Date(w.sentAt).toLocaleString()}</span>
                      </div>
                      <p style={{ fontSize: 14, marginTop: 8 }}>{w.message}</p>
                      {w.reason && <p className="text-muted" style={{ fontSize: 13, marginTop: 4 }}>Reason: {w.reason}</p>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {tab === 'exams' && (
            <div className="glass panel">
              {(!data.sessions || data.sessions.length === 0) ? <div className="empty">No exam history.</div> : (
                <div className="table-wrap">
                  <table className="data-table">
                    <thead>
                      <tr><th>Score</th><th>Violations</th><th>Status</th><th>Date</th></tr>
                    </thead>
                    <tbody>
                      {data.sessions.map((s, i) => (
                        <tr key={i}>
                          <td style={{ fontWeight: 600, color: s.score >= 50 ? 'var(--accent)' : 'var(--danger)' }}>{s.score}</td>
                          <td style={{ color: (Number(s.cheatFlags) || 0) > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>{Number(s.cheatFlags) || 0}</td>
                          <td><span className={`tag ${s.status === 'submitted' ? 'tag-green' : 'tag-amber'}`}>{s.status}</span></td>
                          <td className="text-muted">{new Date(s.createdAt).toLocaleString()}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {tab === 'chats' && (
            <div className="glass panel">
              {(!data.flaggedChats || data.flaggedChats.length === 0) ? <div className="empty">No flagged chats.</div> : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  {data.flaggedChats.map((c, i) => (
                    <div key={i} className="glass" style={{ padding: 14, borderLeft: '3px solid var(--danger)' }}>
                      <div className="flex justify-between items-center mb-2">
                        <span className="tag tag-red">{c.aiClassification}</span>
                        <span className="text-muted" style={{ fontSize: 12 }}>{new Date(c.createdAt).toLocaleString()}</span>
                      </div>
                      <p style={{ fontSize: 14 }}>{c.content}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </>
      )}

      {!loading && !data && selectedId === '' && (
        <div className="glass panel empty">Select a student to view behavior data.</div>
      )}
    </div>
  );
}
