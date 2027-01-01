import { useState, useEffect } from 'react';
import api from '../../api';
import '../pages.css';

// The analytics page used to compute its own averages from a second endpoint,
// which drifted from the report card whenever a mark was missing or an exam
// result had just been synced. It now reads the report card itself for the
// headline numbers and the per-subject table — the exact same source the Report
// Card page renders — and layers the class-comparison columns on top of it.
// Exam results below are read live from the student's own exam history.

function gpaForPercent(p) {
  if (p == null) return null;
  if (p >= 90) return 4.0;
  if (p >= 80) return 3.0;
  if (p >= 70) return 2.0;
  if (p >= 60) return 1.0;
  return 0.0;
}

function evaluatedOf(row) {
  const s1 = row.sem1 != null ? Number(row.sem1) : null;
  const s2 = row.sem2 != null ? Number(row.sem2) : null;
  if (s1 != null && s2 != null) return (s1 + s2) / 2;
  if (s1 != null) return s1;
  if (s2 != null) return s2;
  return null;
}

export default function Analytics() {
  const [card, setCard] = useState(null);   // /student/report-card — same as ReportCard page
  const [subj, setSubj] = useState(null);   // /analytics/subjects — class comparison + focus areas
  const [history, setHistory] = useState(null); // /student/exam-history — live released results
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let alive = true;
    Promise.allSettled([
      api.get('/student/report-card'),
      api.get('/analytics/subjects'),
      api.get('/student/exam-history')
    ]).then(([c, s, h]) => {
      if (!alive) return;
      setCard(c.status === 'fulfilled' ? c.value.data : null);
      setSubj(s.status === 'fulfilled' ? s.value.data : null);
      setHistory(h.status === 'fulfilled' ? h.value.data : null);
    }).finally(() => setLoading(false));
    return () => { alive = false; };
  }, []);

  if (loading) return <div className="page fade-in"><div className="spinner" /></div>;
  if (!card) return <div className="page fade-in"><div className="empty">Could not load your analytics.</div></div>;

  const { passMark, subjectRows = [], overallAvg, evaluationAvg, status, classRank } = card;
  const barWidth = (val) => val != null ? Math.max(0, Math.min(100, val)) : 0;

  // Peer columns come from the class-comparison endpoint, matched by subject
  // name. The report card row is what is displayed, so the two pages can never
  // show a different score for the same subject again.
  const peerByName = new Map((subj?.subjects || []).map(s => [s.name, s]));
  const rows = subjectRows.map((r, i) => {
    const name = r.subject?.name || r.subject || `Subject ${i + 1}`;
    const peer = peerByName.get(name) || {};
    const evaluated = evaluatedOf(r);
    const mark = peer.passMark != null ? peer.passMark : passMark;
    const rounded = evaluated == null ? null : Math.round(evaluated * 100) / 100;
    return {
      name,
      isEes: r.isEes,
      sem1: r.sem1,
      sem2: r.sem2,
      evaluated: rounded,
      passMark: mark,
      classAverage: peer.classAverage ?? null,
      percentile: peer.percentile ?? null,
      status: evaluated == null ? 'No data' : (evaluated >= mark ? 'Passing' : 'Failing')
    };
  });

  const semesterAvgs = [1, 2].map(sem => {
    const vals = subjectRows.map(r => (sem === 1 ? r.sem1 : r.sem2)).filter(v => v != null).map(Number);
    return { semester: sem, avg: vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 100) / 100 : null };
  });

  const focusAreas = rows.filter(r => r.evaluated != null)
    .sort((a, b) => a.evaluated - b.evaluated)
    .slice(0, 3)
    .map(r => ({ name: r.name, score: r.evaluated, note: r.evaluated < r.passMark ? 'Needs improvement' : 'Watch closely' }));

  // Live released exam results, newest first.
  const examResults = (history?.years || [])
    .flatMap(y => (y.exams || []).map(e => ({ ...e, academicYear: y.academicYear })))
    .filter(e => e.resultsReleased && e.score != null)
    .sort((a, b) => new Date(b.submittedAt || b.startedAt || 0) - new Date(a.submittedAt || a.startedAt || 0))
    .slice(0, 10);

  const gpa = gpaForPercent(overallAvg);

  return (
    <div className="page fade-in">
      <h2 className="page-title">My Analytics &amp; Leaderboard</h2>

      <div className="stat-cards" style={{ marginBottom: 24 }}>
        <div className="stat-card glass">
          <div className="stat-value" style={{ color: 'var(--secondary)' }}>{overallAvg != null ? Number(overallAvg).toFixed(2) : '—'}</div>
          <div className="stat-label">Total Average</div>
        </div>
        <div className="stat-card glass">
          <div className="stat-value" style={{ color: 'var(--primary)' }}>{gpa != null ? gpa.toFixed(2) : '—'}</div>
          <div className="stat-label">GPA (4.0)</div>
        </div>
        <div className="stat-card glass">
          <div className="stat-value" style={{ color: 'var(--accent)' }}>{evaluationAvg != null ? Number(evaluationAvg).toFixed(2) : '—'}</div>
          <div className="stat-label">Evaluation Average</div>
        </div>
        <div className="stat-card glass">
          <div className="stat-value">{classRank || '—'}</div>
          <div className="stat-label">Class Rank</div>
        </div>
      </div>

      <div className="glass panel" style={{ marginBottom: 20 }}>
        <div className="panel-title-row" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, marginBottom: 12 }}>
          <div className="panel-title" style={{ margin: 0 }}>Performance by Subject</div>
          <span className={`tag ${status === 'Passed' || status === 'Promoted' ? 'tag-green' : status === 'Failed' ? 'tag-red' : 'tag-amber'}`}>
            {status || 'Pending'} · pass {passMark}%
          </span>
        </div>
        {rows.length > 0 ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Subject</th><th>Sem 1</th><th>Sem 2</th><th>Evaluated</th><th>Pass Mark</th><th>Class Avg</th><th>Percentile</th><th>Status</th></tr>
              </thead>
              <tbody>
                {rows.map((s, i) => (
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
                    <td>{s.percentile != null ? `${s.percentile}th` : '—'}</td>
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
        ) : (
          <div className="empty">No grade data yet.</div>
        )}
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 20 }} className="respons-grid">
        <div className="glass panel">
          <div className="panel-title">Semester-wise Average</div>
          {(!semesterAvgs || semesterAvgs.every(s => s.avg == null)) ? (
            <div className="empty">No semester data yet.</div>
          ) : (
            <div className="flex flex-col gap-3">
              {semesterAvgs.map((s) => s.avg == null ? null : (
                <div key={s.semester}>
                  <div className="flex justify-between" style={{ fontSize: 13, marginBottom: 4 }}>
                    <span>Semester {s.semester}</span>
                    <span style={{ fontWeight: 700 }}>{Number(s.avg).toFixed(1)}%</span>
                  </div>
                  <div style={{ height: 10, background: 'rgba(255,255,255,.06)', borderRadius: 999 }}>
                    <div style={{ width: `${barWidth(s.avg)}%`, height: '100%', background: 'linear-gradient(90deg,var(--accent),#10b981)', borderRadius: 999 }} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="glass panel">
          <div className="panel-title">Focus Areas</div>
          {focusAreas.length > 0 ? (
            <div className="flex flex-col gap-3">
              {focusAreas.map((f, i) => (
                <div key={i}>
                  <div className="flex justify-between" style={{ fontSize: 13, marginBottom: 4 }}>
                    <span>{f.name}</span>
                    <span style={{ fontWeight: 700 }}>{f.score != null ? f.score.toFixed(1) : '—'} · <span style={{ color: f.score < passMark ? '#ef4444' : '#f59e0b' }}>{f.note}</span></span>
                  </div>
                  <div style={{ height: 8, background: 'rgba(255,255,255,.06)', borderRadius: 999 }}>
                    <div style={{ width: `${barWidth(f.score)}%`, height: '100%', background: f.score < passMark ? 'linear-gradient(90deg,#ef4444,#f59e0b)' : 'linear-gradient(90deg,#f59e0b,#22c55e)', borderRadius: 999 }} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty">Your weakest subjects will appear here once you have released marks.</div>
          )}
        </div>
      </div>

      <div className="glass panel" style={{ marginTop: 20 }}>
        <div className="panel-title">Exam Results (live)</div>
        <div className="text-muted" style={{ fontSize: 13, marginBottom: 10 }}>
          Released exam papers as they are graded — these also feed your report card.
        </div>
        {examResults.length > 0 ? (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr><th>Exam</th><th>Subject</th><th>Date</th><th>Score</th><th>Pass Mark</th><th>Result</th></tr>
              </thead>
              <tbody>
                {examResults.map((e) => (
                  <tr key={String(e.sessionId)}>
                    <td style={{ fontWeight: 600 }}>{e.title}</td>
                    <td>{e.subjectName || '—'}</td>
                    <td>{e.submittedAt || e.startedAt ? new Date(e.submittedAt || e.startedAt).toLocaleDateString() : '—'}</td>
                    <td style={{ fontWeight: 700 }}>{e.score != null ? `${Number(e.score).toFixed(1)}%` : '—'}</td>
                    <td>{e.passMark != null ? `${e.passMark}%` : '—'}</td>
                    <td>
                      <span className={`tag ${e.passed === 'Passed' ? 'tag-green' : e.passed === 'Failed' ? 'tag-red' : 'tag-amber'}`}>
                        {e.passed || 'Pending'}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No released exam results yet.</div>
        )}
      </div>
    </div>
  );
}
