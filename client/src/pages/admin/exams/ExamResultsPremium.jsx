import { useState, useEffect } from 'react';
import { useParams, Link } from 'react-router-dom';
import api from '../../../api';
import { useRoleFlags } from '../../../utils/portal';
import Icon from '../../../components/Icon';
import Markdown from '../../../components/studio/Markdown';
import '../../pages.css';
import './examOversight.css';

// The results endpoint returns both the nested session/student records (used by
// older pages) and flat row fields. Fold either shape into one row so the table
// can never render blank just because a caller picked the other shape.
function normalizeRow(r) {
  const sess = r?.session || {};
  const st = r?.student || {};
  const studentRef = typeof r?.student === 'string' || typeof r?.student === 'number'
    ? r.student
    : null;
  return {
    ...r,
    sessionId: r?.sessionId || sess._id,
    studentId: r?.studentId || studentRef || st.studentId || sess.studentId,
    studentName: r?.studentName || r?.name
      || (st.firstName || st.lastName ? `${st.firstName || ''} ${st.lastName || ''}`.trim() : '')
      || r?.studentId || sess.studentId,
    grade: r?.grade ?? st.grade ?? null,
    section: r?.section ?? st.section ?? '',
    status: r?.status || sess.status || 'submitted',
    score: r?.score ?? sess.score ?? null,
    submittedAt: r?.submittedAt || sess.endTime || sess.submittedAt || null,
    cheatFlags: Number(r?.cheatFlags ?? sess.cheatFlags ?? 0) || 0
  };
}

function answersFromDetail(data) {
  if (Array.isArray(data?.answers)) return data.answers;
  return (data?.review || []).map((rev) => {
    const q = rev.question || {};
    const opts = q.options || [];
    const toText = (raw, idx) => {
      if (q.questionType === 'text') return String(raw ?? '');
      const direct = opts.find(o => String(o).trim() === String(raw ?? '').trim());
      if (direct !== undefined) return String(direct);
      const numeric = Number(raw);
      if (Number.isInteger(numeric) && numeric >= 0 && numeric < opts.length) return String(opts[numeric]);
      if (Number.isInteger(idx) && idx >= 0 && idx < opts.length) return String(opts[idx]);
      return String(raw ?? '');
    };
    return {
      questionId: q._id,
      questionText: q.questionText || '',
      studentAnswer: toText(rev.myAnswer, rev.myAnswerIndex),
      correctAnswer: toText(q.correctAnswer, rev.correctAnswerIndex),
      isCorrect: !!rev.isCorrect,
      pointsEarned: rev.pointsEarned || 0,
      points: q.points || 0
    };
  });
}

export default function ExamResultsPremium() {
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

  const loadDetail = async (sessionId) => {
    if (!sessionId) return;
    if (openSession === sessionId && detail) { setOpenSession(null); setDetail(null); return; }
    setOpenSession(sessionId);
    setDetail(null);
    setDetailLoading(true);
    try {
      const res = await api.get(`/admin/exams/results/${sessionId}`);
      setDetail({ ...res.data, answers: answersFromDetail(res.data) });
    } catch {
      setDetail({ error: 'Failed to load answers for this session.' });
    } finally { setDetailLoading(false); }
  };

  const fetchData = async () => {
    setLoadError('');
    try {
      const res = await api.get(`/admin/exams/${examId}/results`);
      setExam(res.data.exam);
      setResults((res.data.results || []).map(normalizeRow));
      if (res.data.exam?.resultsReleasedAt) {
        const d = new Date(res.data.exam.resultsReleasedAt);
        if (!Number.isNaN(d.getTime())) {
          const pad = (n) => String(n).padStart(2, '0');
          setReleaseDate(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`);
        }
      }
    } catch (err) {
      setLoadError(err.response?.data?.error || 'Failed to load results.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { fetchData(); }, [examId]);

  const setRelease = async (e) => {
    e.preventDefault();
    setSaving(true);
    setReleaseMsg('');
    try {
      await api.put(`/admin/exams/${examId}/results-release`, { releaseDate: releaseDate || null });
      setReleaseMsg(releaseDate ? 'Results scheduled/published.' : 'Results hidden.');
      fetchData();
    } catch (err) {
      setReleaseMsg(err.response?.data?.error || 'Failed to update.');
    } finally { setSaving(false); }
  };

  const releaseNow = async () => {
    setSaving(true);
    setReleaseMsg('');
    try {
      await api.put(`/admin/exams/${examId}/results-release`, { releaseDate: new Date().toISOString() });
      setReleaseMsg('Results released now.');
      fetchData();
    } catch (err) {
      setReleaseMsg(err.response?.data?.error || 'Failed to update.');
    } finally { setSaving(false); }
  };

  const handlePrint = () => {
    window.print();
  };

  if (loading) return <div className="exam-ov-page"><div className="spinner" /></div>;

  const relAt = exam?.resultsReleasedAt ? new Date(exam.resultsReleasedAt).getTime() : null;
  const relStatus = relAt === null ? 'hidden' : (relAt <= Date.now() ? 'released' : 'scheduled');

  return (
    <div className="exam-ov-page">
      <header className="exam-ov-hero">
        <div className="exam-ov-hero__content">
          <span className="exam-ov-kicker">Results Management</span>
          <h1 className="exam-ov-hero__title">Exam Results</h1>
          <p className="exam-ov-hero__subtitle">
            {exam?.title} · Grade {exam?.gradeLevel} · {exam?.durationMinutes} min · {results.length} submission(s)
          </p>
          <div className="exam-ov-hero__meta">
            <div className="exam-ov-meta-pill">
              <span className="exam-ov-meta-pill__label">Publication</span>
              <span className="exam-ov-meta-pill__value">{relStatus === 'released' ? 'Released' : relStatus === 'scheduled' ? 'Scheduled' : 'Hidden'}</span>
            </div>
            {relAt && <div className="exam-ov-meta-pill"><span className="exam-ov-meta-pill__label">At</span><span className="exam-ov-meta-pill__value">{new Date(relAt).toLocaleString()}</span></div>}
          </div>
        </div>
        <div className="exam-ov-actions">
          <Link to={`${base}/exams`} className="exam-ov-btn"><Icon name="arrowLeft" size={14} /> Back to Exams</Link>
          <button className="exam-ov-btn" onClick={handlePrint}><Icon name="fileText" size={14} /> Print Results</button>
          <button className="exam-ov-btn" onClick={releaseNow} disabled={saving}><Icon name="check" size={14} /> Release Now</button>
        </div>
      </header>

      {loadError && <div className="exam-ov-panel"><div className="exam-ov-empty">{loadError}</div></div>}

      <section className="exam-ov-panel">
        <header className="exam-ov-panel__header">
          <div>
            <h2 className="exam-ov-panel__title">Publication Control</h2>
            <p className="exam-ov-panel__subtitle">Schedule or hide results for students</p>
          </div>
        </header>
        <div style={{ padding: '20px 26px', display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'end' }}>
          <form onSubmit={setRelease} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'end' }}>
            <div className="exam-ov-filter">
              <span className="exam-ov-filter__label">Release Date & Time</span>
              <input className="exam-ov-filter__input" type="datetime-local" value={releaseDate} onChange={(e) => setReleaseDate(e.target.value)} />
            </div>
            <button className="exam-ov-btn" type="submit" disabled={saving}>{saving ? 'Saving...' : releaseDate ? 'Schedule / Publish' : 'Hide Results'}</button>
          </form>
          {releaseMsg && <span className="exam-ov-card__item-sub">{releaseMsg}</span>}
        </div>
      </section>

      <section className="exam-ov-panel">
        <header className="exam-ov-panel__header">
          <div>
            <h2 className="exam-ov-panel__title">Student Results</h2>
            <p className="exam-ov-panel__subtitle">Per-submission breakdown with answer inspection</p>
          </div>
        </header>
        <div className="exam-ov-table-wrap">
          <table className="exam-ov-table">
            <thead>
              <tr>
                <th>Student</th>
                <th>Status</th>
                <th>Score</th>
                <th>Submitted</th>
                <th>Cheat Flags</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {results.length === 0 ? (
                <tr><td colSpan={6} className="exam-ov-empty">No submissions yet.</td></tr>
              ) : results.map((r, idx) => (
                <tr key={r.sessionId || idx}>
                  <td>
                    <div className="exam-ov-table__title">{r.studentName || r.studentId || 'Unknown student'}</div>
                    <div className="exam-ov-table__sub">{r.studentId}{r.grade ? ` · Grade ${r.grade}` : ''}{r.section ? ` · Sec ${r.section}` : ''}</div>
                  </td>
                  <td><span className="exam-ov-chip exam-ov-chip--gray">{r.status}</span></td>
                  <td>
                    {r.score != null ? (
                      <span style={{ fontWeight: 800, fontSize: 16, color: r.score >= 50 ? '#34d399' : '#f87171' }}>{r.score}%</span>
                    ) : <span className="exam-ov-table__sub">—</span>}
                  </td>
                  <td className="exam-ov-table__sub">{r.submittedAt ? new Date(r.submittedAt).toLocaleString() : '—'}</td>
                  <td><span className={`exam-ov-chip ${r.cheatFlags > 0 ? 'exam-ov-chip--amber' : 'exam-ov-chip--green'}`}>{r.cheatFlags || 0}</span></td>
                  <td><button className="exam-ov-btn" onClick={() => loadDetail(r.sessionId)}><Icon name="eye" size={14} /> {openSession === r.sessionId && detail ? 'Hide' : 'View Answers'}</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {openSession && (
          <div style={{ padding: '20px 26px' }}>
            <div className="exam-ov-card">
              <h3 className="exam-ov-card__title">Answer Review</h3>
              {detailLoading && <div className="spinner" />}
              {detail?.error && <div className="exam-ov-card__item-sub">{detail.error}</div>}
              {detail && !detail.error && (
                <div className="exam-ov-list">
                  {(detail.answers || []).map((a, i) => (
                    <div className="exam-ov-list__item" key={a.questionId || i} style={{ alignItems: 'flex-start' }}>
                      <div className="exam-ov-card__item-text" style={{ flex: 1 }}>
                        <span className="exam-ov-card__item-title">Q{i + 1}. <Markdown inline>{a.questionText}</Markdown></span>
                        <span className="exam-ov-card__item-sub">Student answer: <strong style={{ color: 'var(--text-primary)' }}>{a.studentAnswer ? <Markdown inline>{a.studentAnswer}</Markdown> : '—'}</strong></span>
                        <span className="exam-ov-card__item-sub">Correct answer: {a.correctAnswer ? <Markdown inline>{a.correctAnswer}</Markdown> : '—'}</span>
                      </div>
                      <span className={`exam-ov-chip ${a.isCorrect ? 'exam-ov-chip--green' : 'exam-ov-chip--red'}`}>{a.pointsEarned || 0} / {a.points || 0} pts</span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
