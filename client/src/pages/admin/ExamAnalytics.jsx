import { useState, useEffect, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../api';
import { useRoleFlags } from '../../utils/portal';
import Markdown from '../../components/studio/Markdown';
import '../pages.css';

const DIFFICULTY_COLORS = { easy: 'tag-green', medium: 'tag-amber', hard: 'tag-red' };

// Per-question item analysis. Answers the questions a teacher cannot answer from
// a score alone: which items nobody could answer, and which ones strong students
// did no better on than weak ones.
export default function ExamAnalytics() {
  const { examId } = useParams();
  const { base } = useRoleFlags();
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchData = useCallback(() => {
    setLoading(true);
    api.get(`/admin/exams/${examId}/analytics`)
      .then(res => { setData(res.data); setError(''); })
      .catch(e => setError(e.response?.data?.error || 'Could not load analytics for this exam.'))
      .finally(() => setLoading(false));
  }, [examId]);

  useEffect(() => { fetchData(); }, [fetchData]);

  if (loading) return <div className="page"><div className="spinner" /></div>;

  if (error) {
    return (
      <div className="page">
        <Link to={`${base}/exam-results/${examId}`} className="btn btn-sm btn-ghost">← Results</Link>
        <div className="glass panel mt-3"><div className="empty">{error}</div></div>
      </div>
    );
  }
  if (!data) return <div className="page"><div className="empty">No analytics available.</div></div>;

  const { summary, questions, submissionCount, minSubmissions, sufficient } = data;

  return (
    <div className="page">
      <div className="flex items-center gap-3 mb-1">
        <Link to={`${base}/exam-results/${examId}`} className="btn btn-sm btn-ghost">← Results</Link>
        <h1 className="page-title" style={{ margin: 0, flex: 1 }}>Question Analytics</h1>
        <button className="btn btn-sm btn-outline" onClick={fetchData}>Refresh</button>
      </div>
      <div className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
        {data.exam.title} · based on {submissionCount} submitted {submissionCount === 1 ? 'paper' : 'papers'}
      </div>

      {!sufficient ? (
        <div className="glass panel mb-4" style={{ borderColor: 'var(--amber)' }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6, color: 'var(--amber)' }}>
            Not enough submissions yet
          </div>
          <div className="text-muted" style={{ fontSize: 13 }}>
            {submissionCount} of {minSubmissions} students have submitted. Below that, one
            strong or one weak result can move a percentage by {Math.round(100 / Math.max(1, minSubmissions))} points or
            more, so difficulty and discrimination would read as findings when they are really noise.
            The raw counts below are shown for completeness.
          </div>
        </div>
      ) : (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14, marginBottom: 20 }}>
          <div className="glass stat-card">
            <div className="stat-value">{summary.questionCount}</div>
            <div className="stat-label">Questions</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value">{Math.round(summary.averageP * 100)}%</div>
            <div className="stat-label">Average correct</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value" style={{ color: summary.hardCount ? 'var(--danger)' : 'var(--text-muted)' }}>
              {summary.hardCount}
            </div>
            <div className="stat-label">Under 30% correct</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value" style={{ color: summary.easyCount ? 'var(--amber)' : 'var(--text-muted)' }}>
              {summary.easyCount}
            </div>
            <div className="stat-label">Nearly everyone passed</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value" style={{ color: summary.lowDiscriminationCount ? 'var(--danger)' : 'var(--text-muted)' }}>
              {summary.lowDiscriminationCount}
            </div>
            <div className="stat-label">Poorly separating</div>
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
        {questions.map((q) => {
          const disc = q.discrimination;
          const weakFlag = sufficient && q.pValue < 0.3;
          const easyFlag = sufficient && q.pValue >= 0.85;
          const poorFlag = sufficient && disc && disc.discrimination <= 0.1;
          return (
            <div
              key={q.questionId}
              className="glass"
              style={{
                padding: 16,
                borderLeft: `3px solid ${weakFlag || poorFlag ? 'var(--danger)' : easyFlag ? 'var(--amber)' : 'var(--primary)'}`
              }}
            >
              <div className="flex justify-between items-center" style={{ marginBottom: 8, flexWrap: 'wrap', gap: 8 }}>
                <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>
                  <span className="tag tag-blue">Q{q.number} · {q.points}pt</span>
                  {q.difficulty && <span className={DIFFICULTY_COLORS[q.difficulty]}>{q.difficulty}</span>}
                  {weakFlag && <span className="tag tag-red">Too hard</span>}
                  {easyFlag && <span className="tag tag-amber">Too easy</span>}
                  {poorFlag && <span className="tag tag-red">Weak discrimination</span>}
                </div>
                <div style={{ fontSize: 13, fontWeight: 700, color: 'var(--text-main)' }}>
                  {q.pPercent}% correct
                  <span className="text-muted" style={{ fontWeight: 400 }}> · {q.correct}/{q.responses}</span>
                </div>
              </div>

              <p style={{ fontSize: 14, marginBottom: 10 }}><Markdown inline>{q.questionText}</Markdown></p>

              {q.responses === 0 ? (
                <div className="text-muted" style={{ fontSize: 12 }}>No answers recorded yet.</div>
              ) : (
                <>
                  {/* Answer distribution. An option that beats the correct one is
                      the fastest signal that a question is badly worded. */}
                  {q.distractorAnalysis && (
                    <div style={{ marginBottom: 10 }}>
                      <div className="text-muted" style={{ fontSize: 11, marginBottom: 4 }}>Answer distribution</div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {q.distractorAnalysis.map((opt) => (
                          <div key={opt.index} className="flex items-center gap-2" style={{ fontSize: 12 }}>
                            <span style={{ width: 20, fontWeight: 700, color: opt.isCorrect ? 'var(--accent)' : 'var(--text-muted)' }}>
                              {String.fromCharCode(65 + opt.index)}
                            </span>
                            <span style={{ width: 14, color: opt.isCorrect ? 'var(--accent)' : 'var(--text-muted)' }}>
                              {opt.isCorrect ? '✓' : ''}
                            </span>
                            <span style={{ flex: 1, minWidth: 80, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              <Markdown inline>{opt.label}</Markdown>
                            </span>
                            <div style={{ flex: 1, height: 8, background: 'rgba(255,255,255,.06)', borderRadius: 4, overflow: 'hidden', minWidth: 60 }}>
                              <div style={{
                                width: `${Math.min(100, opt.share)}%`,
                                height: '100%',
                                background: opt.isCorrect ? 'var(--accent)' : 'var(--danger)'
                              }} />
                            </div>
                            <span className="text-muted" style={{ width: 46, textAlign: 'right' }}>{opt.share}%</span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {disc ? (
                    <div className="text-muted" style={{ fontSize: 12 }}>
                      Top third {disc.upperRate}% · bottom third {disc.lowerRate}% ·{' '}
                      <span style={{ color: disc.discrimination > 0.1 ? 'var(--accent)' : 'var(--danger)', fontWeight: 700 }}>
                        discrimination {disc.discrimination > 0 ? '+' : ''}{disc.discrimination}
                      </span>
                      {disc.discrimination <= 0.1 && ' — strong students did about as well as weak ones here, which usually means ambiguous wording.'}
                    </div>
                  ) : (
                    <div className="text-muted" style={{ fontSize: 12 }}>
                      Discrimination needs at least {minSubmissions} submissions.
                    </div>
                  )}
                </>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}