import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../api';
import Markdown from '../../components/studio/Markdown';
import SiteFooter from '../../components/SiteFooter';
import '../pages.css';

export default function ExamResult() {
  const { sessionId } = useParams();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get(`/student/exam-result/${sessionId}`)
      .then((res) => setData(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, [sessionId]);

  const frame = (content) => (
    <div className="public-route">
      {content}
      <SiteFooter variant="app" workspace="Student portal" />
    </div>
  );

  if (loading) return frame(<div className="page"><div className="spinner" /></div>);
  if (!data) return frame(<div className="page"><div className="empty">Failed to load exam result.</div></div>);

  if (data.released === false) {
    return frame(
      <div className="page fade-in">
        <div className="glass card" style={{ textAlign: 'center', padding: 40 }}>
          <div style={{ fontSize: 56, marginBottom: 12 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 700, marginBottom: 6 }}>Results Not Released Yet</div>
          <div className="text-muted" style={{ fontSize: 14, marginBottom: 20 }}>
            {data.exam?.title ? `${data.exam.title} — ` : ''}Your result is not available yet. The teacher/admin will release it soon.
          </div>
          {data.resultsReleasedAt && (
            <div className="tag tag-amber">Scheduled for {new Date(data.resultsReleasedAt).toLocaleString()}</div>
          )}
          <div style={{ marginTop: 24 }}>
            <Link to="/student/exams" className="btn btn-primary">← Back to Exams</Link>
          </div>
        </div>
      </div>
    );
  }

  const { session, exam, review } = data;
  const score = session?.score ?? 0;
  const passed = score >= 50;
  const totalEarned = review?.reduce((s, r) => s + (r.pointsEarned || 0), 0) || 0;
  const totalPossible = review?.reduce((s, r) => s + (r.question?.points || 0), 0) || 0;
  // cheatFlags is a Number on the session, not an array; the old read of
  // `session.violations`/`violationCount` never existed and always showed 0.
  const violationCount = Number(session?.cheatFlags) || 0;

  return frame(
    <div className="page fade-in">
      <h2 className="page-title">Exam Result</h2>

      <div className="glass card" style={{
        textAlign: 'center', padding: 32, marginBottom: 24,
        border: `2px solid ${passed ? 'var(--accent)' : 'var(--danger)'}`
      }}>
        <div style={{ fontSize: 56, marginBottom: 8 }}>{passed ? '🏆' : '❌'}</div>
        <div style={{
          fontSize: 52, fontWeight: 800, fontFamily: 'IBM Plex Sans',
          color: passed ? 'var(--accent)' : 'var(--danger)', marginBottom: 4
        }}>
          {score}%
        </div>
        <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 16 }}>{exam?.title}</div>

        <div className="stat-cards" style={{ justifyContent: 'center' }}>
          <div className="stat-card glass" style={{ minWidth: 140 }}>
            <div className="stat-value" style={{ color: 'var(--primary)', fontSize: 22 }}>{totalEarned}/{totalPossible}</div>
            <div className="stat-label">Points Earned</div>
          </div>
          <div className="stat-card glass" style={{ minWidth: 140 }}>
            <div className="stat-value" style={{ color: passed ? 'var(--accent)' : 'var(--danger)', fontSize: 22 }}>{passed ? 'Passed' : 'Failed'}</div>
            <div className="stat-label">Status</div>
          </div>
          <div className="stat-card glass" style={{ minWidth: 140 }}>
            <div className="stat-value" style={{ color: violationCount > 0 ? 'var(--danger)' : 'var(--accent)', fontSize: 22 }}>{violationCount}</div>
            <div className="stat-label">Violations</div>
          </div>
        </div>
      </div>

      <h3 style={{ fontSize: 18, fontWeight: 700, marginBottom: 16 }}>Detailed Review</h3>

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {review?.map((r, idx) => {
          const q = r.question || {};
          const correct = r.isCorrect;
          return (
            <div key={idx} className="glass card" style={{
              borderLeft: `4px solid ${correct ? 'var(--accent)' : 'var(--danger)'}`
            }}>
              <div className="flex items-center gap-3 mb-3">
                <div style={{
                  width: 32, height: 32, borderRadius: '50%', flexShrink: 0,
                  background: correct ? 'rgba(16,185,129,.15)' : 'rgba(239,68,68,.15)',
                  display: 'flex', alignItems: 'center', justifyContent: 'center',
                  fontWeight: 700, fontSize: 14, color: correct ? 'var(--accent)' : 'var(--danger)'
                }}>
                  {correct ? '✓' : '✗'}
                </div>
                <div style={{ fontWeight: 600, fontSize: 14, flex: 1 }}><Markdown inline>{q.questionText}</Markdown></div>
                <span className={`tag ${correct ? 'tag-green' : 'tag-red'}`}>
                  {correct ? `+${r.pointsEarned || 0}` : `+0`}
                </span>
              </div>

              {q.options && q.options.length > 0 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginLeft: 44 }}>
                  {q.options.map((opt, oi) => {
                    const letter = String.fromCharCode(65 + oi);
                    const isCorrectOption = r.correctAnswerIndex === oi;
                    const isMyAnswer = r.myAnswerIndex === oi;
                    let bg = 'rgba(255,255,255,.02)';
                    let border = 'var(--card-border)';
                    let label = null;

                    if (isCorrectOption) {
                      bg = 'rgba(16,185,129,.1)';
                      border = 'var(--accent)';
                      label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', marginLeft: 8 }}>CORRECT ANSWER</span>;
                    }
                    if (isMyAnswer && !isCorrectOption) {
                      bg = 'rgba(239,68,68,.1)';
                      border = 'var(--danger)';
                      label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--danger)', marginLeft: 8 }}>YOUR CHOICE</span>;
                    }
                    if (isMyAnswer && isCorrectOption) {
                      label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', marginLeft: 8 }}>✓ YOUR CHOICE</span>;
                    }

                    return (
                      <div key={oi} style={{
                        padding: '8px 12px', borderRadius: 8, fontSize: 13,
                        background: bg, border: `1px solid ${border}`
                      }}>
                        <span style={{ fontWeight: 600 }}>{letter}.</span> <Markdown inline>{opt}</Markdown>{label}
                      </div>
                    );
                  })}
                </div>
              )}

              {(!q.options || !q.options.length) && (
                <div style={{ marginLeft: 44, fontSize: 13 }}>
                  <div className="text-muted" style={{ marginBottom: 4 }}>Your Answer:</div>
                  <div style={{ padding: '8px 12px', background: correct ? 'rgba(16,185,129,.1)' : 'rgba(239,68,68,.1)', borderRadius: 8, border: `1px solid ${correct ? 'var(--accent)' : 'var(--danger)'}` }}>
                    {r.myAnswer != null ? <Markdown inline>{String(r.myAnswer)}</Markdown> : 'Not answered'}
                  </div>
                  {q.correctAnswer != null && (
                    <>
                      <div className="text-muted" style={{ marginTop: 8, marginBottom: 4 }}>Correct Answer:</div>
                      <div style={{ padding: '8px 12px', background: 'rgba(16,185,129,.1)', borderRadius: 8, border: '1px solid var(--accent)' }}>
                        <Markdown inline>{String(q.correctAnswer)}</Markdown>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div style={{ marginTop: 24 }}>
        <Link to="/student/exams" className="btn btn-primary">← Back to Exams</Link>
      </div>
    </div>
  );
}
