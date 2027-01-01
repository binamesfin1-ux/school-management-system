import { useState, useEffect, useCallback } from 'react';
import { Link } from 'react-router-dom';
import api from '../../api';
import '../pages.css';

// A student's whole exam record, grouped by academic year. Scores stay hidden
// until the teacher releases them, matching the release gate on the single-exam
// result page.
export default function ExamHistory({ embedded = false }) {
  const [years, setYears] = useState([]);
  const [meta, setMeta] = useState({ totalExams: 0, releasedCount: 0, passMark: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [expanded, setExpanded] = useState({});
  const [yearFilter, setYearFilter] = useState('all');

  const fetchData = useCallback(() => {
    setLoading(true);
    api.get('/student/exam-history')
      .then(res => {
        setYears(res.data.years || []);
        setMeta({
          totalExams: res.data.totalExams || 0,
          releasedCount: res.data.releasedCount || 0,
          passMark: res.data.passMark
        });
        setError('');
        // Open the newest year by default so the page is never an empty wall of
        // collapsed headers.
        const first = (res.data.years || [])[0];
        if (first) setExpanded({ [first.academicYear]: true });
      })
      .catch(e => setError(e.response?.data?.error || 'Could not load your exam history.'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => { fetchData(); }, [fetchData]);

  const toggle = (year) => setExpanded(prev => ({ ...prev, [year]: !prev[year] }));

  // Academic-year filter: "all" keeps the accordion list, a picked year focuses
  // a single year that is always expanded.
  const visibleYears = yearFilter === 'all'
    ? years
    : years.filter(y => y.academicYear === yearFilter);
  const filteredTotals = visibleYears.reduce((acc, y) => ({
    exams: acc.exams + y.examCount,
    released: acc.released + (y.releasedCount || 0)
  }), { exams: 0, released: 0 });
  const shownExams = yearFilter === 'all' ? meta.totalExams : filteredTotals.exams;
  const shownReleased = yearFilter === 'all' ? meta.releasedCount : filteredTotals.released;

  if (loading) return <div className={embedded ? '' : 'page'}><div className="spinner" /></div>;

  const content = (
    <>
      <div className="page-head" style={{ flexWrap: 'wrap', gap: 10 }}>
        <h1 className="page-title" style={embedded ? { fontSize: 18 } : undefined}>My Exam History</h1>
        <div style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10 }}>
          {years.length > 0 && (
            <select
              value={yearFilter}
              onChange={(e) => setYearFilter(e.target.value)}
              aria-label="Filter by academic year"
              style={{ maxWidth: 220 }}
            >
              <option value="all">All academic years</option>
              {years.map((y) => (
                <option key={y.academicYear} value={y.academicYear}>{y.academicYear}</option>
              ))}
            </select>
          )}
          <button className="btn btn-sm btn-outline" onClick={fetchData}>Refresh</button>
        </div>
      </div>

      <div className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
        Every exam you have sat, grouped by academic year. Scores appear once your
        teacher releases the results.
      </div>

      {error && <div className="glass panel"><div className="error-text">{error}</div></div>}

      {!error && years.length > 0 && (
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 14, marginBottom: 20 }}>
          <div className="glass stat-card">
            <div className="stat-value">{shownExams}</div>
            <div className="stat-label">Exams taken</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value">{shownReleased}</div>
            <div className="stat-label">Results released</div>
          </div>
          <div className="glass stat-card">
            <div className="stat-value">{yearFilter === 'all' ? years.length : 1}</div>
            <div className="stat-label">Academic years</div>
          </div>
          {meta.passMark !== null && (
            <div className="glass stat-card">
              <div className="stat-value">{meta.passMark}%</div>
              <div className="stat-label">Your pass mark now</div>
            </div>
          )}
        </div>
      )}

      {!error && years.length === 0 && (
        <div className="glass card empty">
          <div style={{ fontSize: 40, marginBottom: 10 }}>📚</div>
          <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>No exams on record yet</div>
          <div className="text-muted" style={{ fontSize: 13 }}>
            Once you sit an exam it will appear here, and stay here for every future year.
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {visibleYears.map((year) => {
          const open = yearFilter === 'all' ? !!expanded[year.academicYear] : true;
          return (
            <div key={year.academicYear} className="glass panel" style={{ margin: 0 }}>
              <div
                className="flex justify-between items-center"
                style={{ cursor: 'pointer', gap: 12, flexWrap: 'wrap' }}
                onClick={() => toggle(year.academicYear)}
              >
                <div>
                  <div style={{ fontWeight: 700, fontSize: 16 }}>{year.academicYear}</div>
                  <div className="text-muted" style={{ fontSize: 12 }}>
                    {year.examCount} {year.examCount === 1 ? 'exam' : 'exams'} · {year.releasedCount} released
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  {year.average !== null ? (
                    <>
                      <span style={{ fontWeight: 800, fontSize: 18, color: 'var(--text-main)' }}>
                        {year.average}%
                      </span>
                      {year.passed !== null && (
                        <span className={`tag ${year.passed === 'Passed' ? 'tag-green' : 'tag-red'}`}>
                          {year.passedCount}/{year.passedCount + year.failedCount} passed
                        </span>
                      )}
                    </>
                  ) : (
                    <span className="tag tag-amber">Nothing released yet</span>
                  )}
                  <span className="text-muted">{open ? '▾' : '▸'}</span>
                </div>
              </div>

              {open && (
                <div className="table-wrap" style={{ marginTop: 14 }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Exam</th>
                        <th>Subject</th>
                        <th>Grade</th>
                        <th>Sem</th>
                        <th>Date</th>
                        <th>Score</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {year.exams.map((exam) => (
                        <tr key={exam.sessionId}>
                          <td style={{ fontWeight: 600 }}>{exam.title}</td>
                          <td>{exam.subjectName || <span className="text-muted">—</span>}</td>
                          <td className="text-muted">{exam.gradeLevel}</td>
                          <td>{exam.semester}</td>
                          <td className="text-muted" style={{ fontSize: 12 }}>
                            {new Date(exam.submittedAt || exam.startedAt).toLocaleDateString()}
                          </td>
                          <td>
                            {exam.score !== null ? (
                              <span className="flex items-center gap-2">
                                <span style={{
                                  fontWeight: 700,
                                  color: exam.passed === 'Passed' ? 'var(--accent)' : 'var(--danger)'
                                }}>
                                  {exam.score}%
                                </span>
                                {exam.passed && (
                                  <span className={`tag ${exam.passed === 'Passed' ? 'tag-green' : 'tag-red'}`}>
                                    {exam.passed}
                                  </span>
                                )}
                              </span>
                            ) : exam.status === 'in_progress' ? (
                              <span className="tag tag-blue">In progress</span>
                            ) : exam.pendingRelease ? (
                              <span
                                className="tag tag-amber"
                                title={exam.resultsReleasedAt
                                  ? `Releases ${new Date(exam.resultsReleasedAt).toLocaleString()}`
                                  : 'Not released yet'}
                              >
                                Not released
                              </span>
                            ) : (
                              <span className="tag">—</span>
                            )}
                          </td>
                          <td>
                            {exam.resultsReleased && (
                              <Link to={`/student/exam-result/${exam.sessionId}`} className="btn btn-sm btn-outline">
                                View
                              </Link>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </>
  );

  if (embedded) return content;
  return <div className="page">{content}</div>;
}