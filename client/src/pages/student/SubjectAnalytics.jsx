import { useState, useEffect } from 'react';
import api from '../../api';
import '../pages.css';

export default function SubjectAnalytics() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/analytics/subjects')
      .then(res => setData(res.data))
      .catch(() => setData(null))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="page fade-in"><div className="spinner" /></div>;

  const barWidth = (v) => v != null ? Math.max(0, Math.min(100, v)) : 0;

  return (
    <div className="page fade-in">
      <h2 className="page-title">My Subject Analytics</h2>

      <div className="stat-cards">
        <div className="stat-card glass">
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{data?.evaluationAvg != null ? Number(data.evaluationAvg).toFixed(2) + '%' : '—'}</div>
          <div className="stat-label">Evaluation Average</div>
        </div>
        <div className="stat-card glass">
          <div className="stat-value">{data?.passMark != null ? data.passMark + '%' : '—'}</div>
          <div className="stat-label">Pass Mark</div>
        </div>
        <div className="stat-card glass">
          <div className="stat-value">{data?.student?.grade != null ? 'Grade ' + data.student.grade : '—'}</div>
          <div className="stat-label">{data?.student?.fullName || 'Student'}</div>
        </div>
      </div>

      <div className="glass panel" style={{ marginBottom: 20 }}>
        <div className="panel-title">Performance by Subject</div>
        {(!data?.subjects || data.subjects.length === 0) ? (
          <div className="empty">No subject analytics yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Subject</th><th>Sem 1</th><th>Sem 2</th><th>Evaluated</th><th>Pass Mark</th><th>Class Avg</th><th>Percentile</th><th>Status</th></tr>
              </thead>
              <tbody>
                {data.subjects.map((s, i) => (
                  <tr key={i}>
                    <td>{s.name}{s.isEes ? ' ⭐' : ''}</td>
                    <td>{s.sem1 != null ? Number(s.sem1).toFixed(1) : '—'}</td>
                    <td>{s.sem2 != null ? Number(s.sem2).toFixed(1) : '—'}</td>
                    <td style={{ width: 220 }}>
                      {s.evaluated != null ? (
                        <>
                          <div className="flex justify-between" style={{ fontSize: 12, marginBottom: 3 }}>
                            <span style={{ fontWeight: 700 }}>{Number(s.evaluated).toFixed(1)}%</span>
                            <span className="text-muted">pass {s.passMark}%</span>
                          </div>
                          <div style={{ height: 8, background: 'rgba(255,255,255,.06)', borderRadius: 999, position: 'relative' }}>
                            <div style={{ width: `${barWidth(s.evaluated)}%`, height: '100%', background: 'linear-gradient(90deg,var(--primary),var(--secondary))', borderRadius: 999 }} />
                          </div>
                        </>
                      ) : '—'}
                    </td>
                    <td>{s.passMark}</td>
                    <td>{s.classAverage != null ? Number(s.classAverage).toFixed(1) : '—'}</td>
                    <td>{s.percentile != null ? s.percentile + 'th' : '—'}</td>
                    <td>
                      {s.status === 'Passing' ? <span style={{ color: '#22c55e' }}>Passing</span>
                        : s.status === 'Failing' ? <span style={{ color: '#ef4444' }}>Needs help</span>
                        : <span className="text-muted">No data</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {data?.focusAreas && data.focusAreas.length > 0 && (
        <div className="glass panel">
          <div className="panel-title">Focus Areas</div>
          {data.focusAreas.map((f, i) => (
            <div key={i} style={{ marginBottom: 12 }}>
              <div className="flex justify-between" style={{ fontSize: 13, marginBottom: 4 }}>
                <span>{f.name}</span>
                <span style={{ fontWeight: 700 }}>{f.score != null ? f.score.toFixed(1) : '—'} · <span style={{ color: f.score < data.passMark ? '#ef4444' : '#f59e0b' }}>{f.note}</span></span>
              </div>
              <div style={{ height: 8, background: 'rgba(255,255,255,.06)', borderRadius: 999 }}>
                <div style={{ width: `${barWidth(f.score)}%`, height: '100%', background: f.score < data.passMark ? 'linear-gradient(90deg,#ef4444,#f59e0b)' : 'linear-gradient(90deg,#f59e0b,#22c55e)', borderRadius: 999 }} />
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
