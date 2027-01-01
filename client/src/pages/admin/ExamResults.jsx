import { useState, useEffect, Fragment } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../api';
import { useRoleFlags } from '../../utils/portal';
import Markdown from '../../components/studio/Markdown';
import '../pages.css';

export default function ExamResults() {
  const { examId } = useParams();
  const { base } = useRoleFlags();
  const [exam, setExam] = useState(null);
  const [results, setResults] = useState([]);
  const [loading, setLoading] = useState(true);
  const [releaseDate, setReleaseDate] = useState('');
  const [releaseMsg, setReleaseMsg] = useState('');
  const [saving, setSaving] = useState(false);
  const [openSession, setOpenSession] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);

  const [loadError, setLoadError] = useState('');

  const loadDetail = async (sessionId, studentLabel) => {
    if (!sessionId) return;
    if (openSession === sessionId && detail) { setOpenSession(null); setDetail(null); return; }
    setOpenSession(sessionId);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await api.get(`/admin/exams/results/${sessionId}`);
      setDetail({ ...res.data, studentLabel });
    } catch (e) {
      setDetail(null);
      setOpenSession(null);
      setLoadError(e.response?.data?.error || 'Failed to load detail.');
    } finally { setDetailLoading(false); }
  };

  const fetchData = () => {
    setLoadError('');
    api.get(`/admin/exams/${examId}/results`).then(res => {
      setExam(res.data.exam);
      setResults(res.data.results || []);
      const ra = res.data.exam?.resultsReleasedAt;
      setReleaseDate(ra ? new Date(ra).toISOString().slice(0, 16) : '');
    }).catch(e => {
      // A swallowed rejection rendered an empty table that looked identical to
      // a crash, which is how the reported blank page actually appeared.
      setResults([]);
      setLoadError(e.response?.data?.error
        || (e.response?.status === 403 ? 'You do not have permission to view these results.'
          : e.response?.status === 404 ? 'This exam was not found.'
            : 'Could not load results. Check the console and your connection.'));
    }).finally(() => setLoading(false));
  };

  useEffect(fetchData, [examId]);

  const released = exam?.resultsReleasedAt && new Date(exam.resultsReleasedAt).getTime() <= Date.now();

  const setRelease = async (dateValue) => {
    setSaving(true);
    setReleaseMsg('');
    try {
      const res = await api.put(`/admin/exams/${examId}/results-release`, { releaseDate: dateValue });
      setExam(res.data.exam);
      setReleaseDate(res.data.exam.resultsReleasedAt ? new Date(res.data.exam.resultsReleasedAt).toISOString().slice(0, 16) : '');
      setReleaseMsg('Release schedule updated.');
    } catch (e) {
      setReleaseMsg(e.response?.data?.error || 'Failed to update release.');
    } finally { setSaving(false); }
  };

  if (loading) return <div className="spinner" />;

  const scheduled = exam?.resultsReleasedAt && new Date(exam.resultsReleasedAt).getTime() > Date.now();

  return (
    <div className="page">
      <div className="page-head">
        <h1 className="page-title">{exam ? exam.title : 'Exam'} — Results</h1>
        <Link to={`${base}/exam-analytics/${examId}`} className="btn btn-sm btn-outline">
          Question Analytics
        </Link>
      </div>

      <div className="glass panel mb-4">
        <h3 className="panel-title">Result Release</h3>
        <div className="text-muted" style={{ fontSize: 13, marginBottom: 12 }}>
          Students can only view their result after you release it. You can see all scores here immediately and pick a release date/time.
        </div>
        <div className="flex gap-2" style={{ flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div>
            <label className="text-muted" style={{ fontSize: 12 }}>Release date/time</label>
            <input type="datetime-local" value={releaseDate} onChange={e => setReleaseDate(e.target.value)} />
          </div>
          <button className="btn btn-primary" disabled={saving || !releaseDate} onClick={() => setRelease(releaseDate)}>
            {saving ? 'Saving...' : 'Schedule Release'}
          </button>
          <button className="btn btn-success" disabled={saving} onClick={() => setRelease(new Date().toISOString())}>Release Now</button>
          <button className="btn btn-outline" disabled={saving} onClick={() => setRelease(null)}>Keep Hidden</button>
        </div>
        <div style={{ marginTop: 10, fontSize: 13 }}>
          {released && <span className="tag tag-green">Released — students can now see their results</span>}
          {scheduled && <span className="tag tag-amber">Scheduled — will release {new Date(exam.resultsReleasedAt).toLocaleString()}</span>}
          {!released && !scheduled && <span className="tag tag-red">Hidden — students cannot see results yet</span>}
        </div>
        {releaseMsg && <div className="text-muted" style={{ marginTop: 8, fontSize: 13 }}>{releaseMsg}</div>}
      </div>

      <div className="glass panel">
        {loadError && (
          <div className="empty" style={{ color: 'var(--danger)' }}>
            {loadError}
            <div style={{ marginTop: 10 }}>
              <button className="btn btn-outline btn-sm" onClick={fetchData}>Retry</button>
            </div>
          </div>
        )}
        {!loadError && results.length === 0 ? (
          <div className="empty">No results yet.</div>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Student Name</th>
                  <th>Student ID</th>
                  <th>Score (%)</th>
                  <th>Violations</th>
                  <th>Submitted</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => {
                  const sess = r.session || {};
                  const pct = sess.score != null ? Math.round(Number(sess.score)) : null;
                  // cheatFlags is a Number in the schema, not an array — `.length`
                  // was always undefined so this column read 0 for every student.
                  const violations = Number(sess.cheatFlags) || 0;
                  const isOpen = openSession === sess._id;
                  return (
                    <Fragment key={i}>
                      <tr>
                        <td style={{ fontWeight: 600 }}>{r.name || '—'}</td>
                        <td>{r.student?.studentId || '—'}</td>
                        <td style={{ color: pct >= 50 ? 'var(--accent)' : 'var(--danger)', fontWeight: 600 }}>{pct != null ? `${pct}%` : '—'}</td>
                        <td style={{ color: violations > 0 ? 'var(--danger)' : 'var(--text-muted)' }}>{violations}</td>
                        <td className="text-muted">{sess.endTime ? new Date(sess.endTime).toLocaleString() : '—'}</td>
                        <td>
                          <button className="btn btn-sm btn-outline" onClick={() => loadDetail(sess._id, r.name)}>
                            {isOpen ? 'Hide' : 'View'}
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr>
                          <td colSpan={6} style={{ padding: 0, background: 'rgba(255,255,255,.015)' }}>
                            <div style={{ padding: 16 }}>
                              {detailLoading ? (
                                <div className="spinner" />
                              ) : detail ? (
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                                  <div style={{ fontWeight: 700, fontSize: 15 }}>
                                    {detail.studentLabel || 'Student'} — {detail.session ? `${detail.session.score}%` : ''}
                                  </div>
                                  {(detail.review || []).map((rev, qi) => {
                                    const opts = rev.question.options || [];
                                    const correctIdx = rev.correctAnswerIndex;
                                    const myIdx = rev.myAnswerIndex;
                                    const answered = myIdx !== undefined && myIdx !== null && myIdx !== -1;
                                    return (
                                      <div key={rev.question._id || qi} style={{
                                        border: '1px solid var(--card-border)', borderRadius: 10, padding: 12
                                      }}>
                                        <div className="flex items-center gap-3 mb-2">
                                          <span style={{ fontWeight: 600, fontSize: 14, flex: 1 }}>{qi + 1}. <Markdown inline>{rev.question.questionText}</Markdown></span>
                                          <span className={`tag ${rev.isCorrect ? 'tag-green' : 'tag-red'}`}>
                                            {rev.isCorrect ? `+${rev.pointsEarned || 0}` : '+0'}
                                          </span>
                                        </div>
                                        {opts.length > 0 ? opts.map((opt, oi) => {
                                          const letter = String.fromCharCode(65 + oi);
                                          const isCorrectOpt = correctIdx === oi;
                                          const isChosen = myIdx === oi;
                                          let bg = 'rgba(255,255,255,.02)';
                                          let border = 'var(--card-border)';
                                          let label = null;
                                          if (isCorrectOpt) { bg = 'rgba(16,185,129,.1)'; border = 'var(--accent)'; label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', marginLeft: 8 }}>CORRECT ANSWER</span>; }
                                          if (isChosen && !isCorrectOpt) { bg = 'rgba(239,68,68,.1)'; border = 'var(--danger)'; label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--danger)', marginLeft: 8 }}>STUDENT'S CHOICE</span>; }
                                          if (isChosen && isCorrectOpt) { label = <span style={{ fontSize: 11, fontWeight: 700, color: 'var(--accent)', marginLeft: 8 }}>✓ CHOSEN & CORRECT</span>; }
                                          return (
                                            <div key={oi} style={{ padding: '7px 12px', borderRadius: 8, fontSize: 13, background: bg, border: `1px solid ${border}` }}>
                                              <span style={{ fontWeight: 600 }}>{letter}.</span> <Markdown inline>{opt}</Markdown> {label}
                                            </div>
                                          );
                                        }) : (
                                          <div style={{ fontSize: 13, marginLeft: 4 }}>
                                            <div className="text-muted">Student's answer: <b>{answered ? <Markdown inline>{String(rev.myAnswer)}</Markdown> : 'Not answered'}</b></div>
                                            <div className="text-muted">Correct answer: <b><Markdown inline>{String(rev.question.correctAnswer)}</Markdown></b></div>
                                          </div>
                                        )}
                                        {!answered && opts.length > 0 && (
                                          <div style={{ fontSize: 12, color: 'var(--danger)', marginTop: 6 }}>Not answered</div>
                                        )}
                                      </div>
                                    );
                                  })}
                                </div>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
