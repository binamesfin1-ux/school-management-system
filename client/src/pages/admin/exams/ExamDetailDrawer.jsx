import { useEffect, useState } from 'react';
import Icon from '../../../components/Icon';
import Markdown from '../../../components/studio/Markdown';
import api from '../../../api';
import './examOversight.css';

function fmt(v) {
  if (!v) return '—';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString();
}

function Stat({ label, value }) {
  return (
    <div className="exam-ov-drawer__item">
      <span className="exam-ov-drawer__label">{label}</span>
      <span className="exam-ov-drawer__value">{value ?? '—'}</span>
    </div>
  );
}

export default function ExamDetailDrawer({ examId, onClose }) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setLoading(true);
    setError('');
    api.get(`/exam-oversight/exams/${examId}`)
      .then(res => { if (live) setData(res.data); })
      .catch(err => { if (live) setError(err.response?.data?.error || 'Failed to load exam details.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [examId]);

  const exam = data?.exam || {};
  const stats = data?.stats || {};
  const questions = data?.questions || [];
  const sessions = data?.sessions || [];

  return (
    <div className="exam-ov-drawer-backdrop" onClick={onClose}>
      <div className="exam-ov-drawer" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header className="exam-ov-drawer__header">
          <div>
            <h2 className="exam-ov-drawer__title">{exam.title || 'Exam details'}</h2>
            <p className="exam-ov-drawer__subtitle">Grade {exam.gradeLevel} · {exam.subject?.name || 'No subject'} {exam.subject?.stream ? `· ${exam.subject.stream}` : ''}</p>
          </div>
          <button className="exam-ov-btn" onClick={onClose}><Icon name="x" size={14} /> Close</button>
        </header>
        <div className="exam-ov-drawer__body">
          {loading && <div className="spinner" />}
          {error && <div className="exam-ov-empty">{error}</div>}
          {!loading && !error && (
            <>
              <section>
                <div className="exam-ov-panel__header" style={{ padding: '0 0 12px' }}>
                  <div>
                    <h3 className="exam-ov-panel__title" style={{ fontSize: 16 }}>Overview</h3>
                    <p className="exam-ov-panel__subtitle">Configuration, schedule, and ownership</p>
                  </div>
                </div>
                <div className="exam-ov-drawer__grid">
                  <Stat label="Status" value={exam.status} />
                  <Stat label="Duration" value={`${exam.durationMinutes || 0} min`} />
                  <Stat label="Max Marks" value={exam.maxMarks} />
                  <Stat label="Weight" value={exam.weight == null ? 'Legacy' : exam.weight} />
                  <Stat label="Include in final mark" value={exam.includeInFinalMark === false ? 'No' : 'Yes'} />
                  <Stat label="Semester" value={exam.semester} />
                  <Stat label="Academic Year" value={exam.academicYear || '—'} />
                  <Stat label="Created By" value={exam.createdByUser?.name || '—'} />
                  <Stat label="Scheduled Start" value={fmt(exam.scheduledStart)} />
                  <Stat label="Scheduled End" value={fmt(exam.scheduledEnd)} />
                  <Stat label="Started At" value={fmt(exam.startedAt)} />
                  <Stat label="Ended At" value={fmt(exam.endedAt)} />
                  <Stat label="Results Released" value={fmt(exam.resultsReleasedAt)} />
                </div>
              </section>
              <section>
                <div className="exam-ov-panel__header" style={{ padding: '0 0 12px' }}>
                  <div>
                    <h3 className="exam-ov-panel__title" style={{ fontSize: 16 }}>Participation & Results</h3>
                    <p className="exam-ov-panel__subtitle">Based on sessions and submitted attempts</p>
                  </div>
                </div>
                <div className="exam-ov-drawer__grid">
                  <Stat label="Eligible Students (current)" value={stats.eligibleStudents} />
                  <Stat label="Sessions" value={stats.sessionsCount} />
                  <Stat label="Submitted" value={stats.submittedCount} />
                  <Stat label="Graded" value={stats.gradedCount} />
                  <Stat label="Pass Mark" value={stats.passMark} />
                  <Stat label="Passed" value={stats.passedCount} />
                  <Stat label="Pass Rate" value={stats.passRate == null ? '—' : `${stats.passRate.toFixed(1)}%`} />
                  <Stat label="Average Score" value={stats.averageScore == null ? '—' : stats.averageScore.toFixed(1)} />
                </div>
              </section>
              <section>
                <div className="exam-ov-panel__header" style={{ padding: '0 0 12px' }}>
                  <div>
                    <h3 className="exam-ov-panel__title" style={{ fontSize: 16 }}>Questions</h3>
                    <p className="exam-ov-panel__subtitle">{questions.length} question(s)</p>
                  </div>
                </div>
                <div className="exam-ov-list">
                  {questions.length === 0 && <div className="exam-ov-empty">No questions found.</div>}
                  {questions.map((q, idx) => (
                    <div className="exam-ov-list__item" key={q._id || idx}>
                      <div className="exam-ov-card__item-text">
                        <span className="exam-ov-card__item-title">Q{idx + 1}. <Markdown inline>{q.questionText}</Markdown></span>
                        <span className="exam-ov-card__item-sub">{q.questionType} · {q.points} pt(s) · {q.difficultyBand || 'difficulty unmeasured'}</span>
                      </div>
                      <span className="exam-ov-chip exam-ov-chip--gray">{q.options?.length || 0} options</span>
                    </div>
                  ))}
                </div>
              </section>
              <section>
                <div className="exam-ov-panel__header" style={{ padding: '0 0 12px' }}>
                  <div>
                    <h3 className="exam-ov-panel__title" style={{ fontSize: 16 }}>Recent Sessions</h3>
                    <p className="exam-ov-panel__subtitle">Latest sitting activity</p>
                  </div>
                </div>
                <div className="exam-ov-table-wrap">
                  <table className="exam-ov-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Status</th>
                        <th>Score</th>
                        <th>Cheat Flags</th>
                        <th>Started</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sessions.slice(0, 25).map((s) => (
                        <tr key={s._id}>
                          <td>{s.studentId}</td>
                          <td>{s.status}</td>
                          <td>{s.score == null ? '—' : s.score}</td>
                          <td>{s.cheatFlags || 0}</td>
                          <td>{fmt(s.startTime)}</td>
                        </tr>
                      ))}
                      {sessions.length === 0 && (
                        <tr><td colSpan={5} className="exam-ov-empty">No sessions yet.</td></tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
