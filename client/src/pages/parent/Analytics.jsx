import { useState, useEffect, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import Icon from '../../components/Icon';
import '../pages.css';
import '../../components/premium.css';
import './familyPortal.css';

function subjectTone(status) {
  if (status === 'Passing') return 'green';
  if (status === 'Failing') return 'red';
  return 'muted';
}

function subjectLabel(status) {
  if (status === 'Passing') return 'Passing';
  if (status === 'Failing') return 'Needs help';
  return 'No data';
}

export default function ParentAnalytics() {
  const [params, setParams] = useSearchParams();
  const [children, setChildren] = useState([]);
  const [data, setData] = useState(null);
  const [studentId, setStudentId] = useState(params.get('student') || '');
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');

  useEffect(() => {
    api.get('/family/children').then(res => {
      const list = (res.data.children || []).map(c => c.student).filter(Boolean);
      setChildren(list);
      if (!studentId && list.length) {
        const first = list[0].studentId;
        setStudentId(first);
        setParams({ student: first }, { replace: true });
      }
    }).catch(() => {
      setChildren([]);
      setErr('Could not load your children.');
    });
  }, []);

  useEffect(() => {
    if (!studentId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setErr('');
    api.get('/analytics/subjects', { params: { studentId } })
      .then(res => setData(res.data))
      .catch(e => {
        setData(null);
        setErr(e.response?.data?.error || 'Could not load subject analytics.');
      })
      .finally(() => setLoading(false));
  }, [studentId]);

  const subjects = useMemo(() => data?.subjects || [], [data]);
  const graded = useMemo(() => subjects.filter(s => s.evaluated != null), [subjects]);
  const needingHelp = useMemo(() => graded.filter(s => s.status === 'Failing').length, [graded]);
  const passing = graded.length - needingHelp;
  const focusAreas = data?.focusAreas || [];
  const selected = children.find(c => c.studentId === studentId);
  const barWidth = (value) => (value != null ? Math.max(0, Math.min(100, value)) : 0);

  return (
    <div className="pm-page fade-in">
      <section className="pm-hero">
        <div className="pm-hero-copy">
          <span className="pm-kicker"><span className="pm-kicker-dot" />Academic insight</span>
          <h1 className="pm-title">Subject analytics</h1>
          <p className="pm-subtitle">
            A clear subject-by-subject view of your child's marks, class averages and where
            extra support at home would make the biggest difference.
          </p>
          {data?.student && (
            <div className="pm-chips">
              <span className="pm-chip is-accent"><Icon name="user" size={13} />{data.student.fullName}</span>
              <span className="pm-chip">Grade {data.student.grade}</span>
              <span className="pm-chip">Pass mark {data.passMark}</span>
              <span className="pm-chip">{data.subject?.comparedYear || data.year}</span>
            </div>
          )}
        </div>

        <div className="pm-hero-actions">
          <label className="pm-field" style={{ minWidth: 230 }}>
            <span className="pm-field-label">Child</span>
            <select
              value={studentId}
              onChange={(e) => {
                setStudentId(e.target.value);
                setParams({ student: e.target.value }, { replace: true });
              }}
              disabled={children.length === 0}
            >
              {children.length === 0 && <option value="">No children linked</option>}
              {children.map(c => (
                <option key={c.studentId} value={c.studentId}>{c.firstName} {c.lastName} - {c.studentId}</option>
              ))}
            </select>
          </label>
        </div>
      </section>

      {err && <div className="pm-alert"><Icon name="alertCircle" size={16} /><span>{err}</span></div>}

      {loading ? (
        <div className="pm-grid cols-2">
          <div className="pm-skeleton" style={{ height: 150 }} />
          <div className="pm-skeleton" style={{ height: 150 }} />
        </div>
      ) : !data ? (
        <div className="pm-panel">
          <div className="fp-empty">
            <div className="fp-empty-icon" aria-hidden="true"><Icon name="trend" size={22} /></div>
            <div className="fp-empty-title">No analytics available</div>
            <div className="fp-empty-hint">
              {selected
                ? `No subject data has been recorded for ${selected.firstName} yet.`
                : 'Ask the school office to link your child to this account first.'}
            </div>
          </div>
        </div>
      ) : (
        <>
          <div className="pm-stat-grid">
            <div className="pm-stat pm-tone-blue">
              <span className="pm-stat-icon"><Icon name="award" size={18} /></span>
              <div className="pm-stat-body">
                <span className="pm-stat-value">{data.evaluationAvg != null ? `${data.evaluationAvg.toFixed(2)}%` : '--'}</span>
                <span className="pm-stat-label">Evaluation average</span>
                <span className="pm-stat-hint">Across evaluated subjects</span>
              </div>
            </div>
            <div className="pm-stat pm-tone-green">
              <span className="pm-stat-icon"><Icon name="checkCircle" size={18} /></span>
              <div className="pm-stat-body">
                <span className="pm-stat-value">{passing}</span>
                <span className="pm-stat-label">Subjects passing</span>
                <span className="pm-stat-hint">At or above the pass mark</span>
              </div>
            </div>
            <div className={`pm-stat ${needingHelp ? 'pm-tone-red' : 'pm-tone-violet'}`}>
              <span className="pm-stat-icon"><Icon name={needingHelp ? 'alertTriangle' : 'bookOpen'} size={18} /></span>
              <div className="pm-stat-body">
                <span className="pm-stat-value">{needingHelp}</span>
                <span className="pm-stat-label">Need support</span>
                <span className="pm-stat-hint">{needingHelp ? 'Below the pass mark' : 'No subject below the pass mark'}</span>
              </div>
            </div>
            <div className="pm-stat pm-tone-amber">
              <span className="pm-stat-icon"><Icon name="clipboardList" size={18} /></span>
              <div className="pm-stat-body">
                <span className="pm-stat-value">{graded.length}/{subjects.length}</span>
                <span className="pm-stat-label">Subjects graded</span>
                <span className="pm-stat-hint">Pass mark {data.passMark}</span>
              </div>
            </div>
          </div>

          <div className="pm-grid ratio-2-1">
            <section className="pm-panel">
              <div className="pm-panel-head">
                <div>
                  <span className="pm-panel-kicker">Marks</span>
                  <h2 className="pm-panel-title">Subject results</h2>
                  <p className="pm-panel-sub">Semester marks, class average and percentile for every subject.</p>
                </div>
                <span className="pm-count-pill">{subjects.length} subjects</span>
              </div>

              {subjects.length === 0 ? (
                <div className="pm-empty">
                  <span className="pm-empty-icon"><Icon name="bookOpen" size={18} /></span>
                  <div>
                    <strong>No subjects yet</strong>
                    <p>No subjects are configured for this class yet.</p>
                  </div>
                </div>
              ) : (
                <div className="table-wrap">
                  <table className="fp-table">
                    <thead>
                      <tr>
                        <th>Subject</th>
                        <th>Sem 1</th>
                        <th>Sem 2</th>
                        <th>Evaluated</th>
                        <th>Class avg</th>
                        <th>Percentile</th>
                        <th>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {subjects.map((s, i) => (
                        <tr key={`${s.name}-${i}`}>
                          <td>
                            <strong>{s.name}</strong>
                            {s.isEes && <span className="pm-badge violet" style={{ marginLeft: 6 }}>Decisive</span>}
                          </td>
                          <td>{s.sem1 != null ? s.sem1 : '--'}</td>
                          <td>{s.sem2 != null ? s.sem2 : '--'}</td>
                          <td><strong>{s.evaluated != null ? s.evaluated.toFixed(1) : '--'}</strong></td>
                          <td>{s.classAverage != null ? s.classAverage.toFixed(1) : '--'}</td>
                          <td>{s.percentile != null ? `${s.percentile}th` : '--'}</td>
                          <td><span className={`pm-badge ${subjectTone(s.status)}`}>{subjectLabel(s.status)}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="pm-panel">
              <div className="pm-panel-head">
                <div>
                  <span className="pm-panel-kicker">Support</span>
                  <h2 className="pm-panel-title">Focus areas</h2>
                  <p className="pm-panel-sub">Where a little practice at home can lift the next result.</p>
                </div>
              </div>

              {focusAreas.length === 0 ? (
                <div className="pm-empty">
                  <span className="pm-empty-icon"><Icon name="checkCircle" size={18} /></span>
                  <div>
                    <strong>No focus areas</strong>
                    <p>Every evaluated subject is at or above the pass mark.</p>
                  </div>
                </div>
              ) : (
                <div className="pm-bars">
                  {focusAreas.map((f, i) => {
                    const below = f.score != null && f.score < data.passMark;
                    return (
                      <div key={`${f.name}-${i}`}>
                        <div className="pm-bar-row">
                          <span className="pm-bar-label">{f.name}</span>
                          <div className="pm-bar-track">
                            <span
                              className={`pm-bar-fill ${below ? 'red' : 'amber'}`}
                              style={{ width: `${barWidth(f.score)}%` }}
                            />
                          </div>
                          <strong>{f.score != null ? f.score.toFixed(1) : '--'}</strong>
                        </div>
                        <div className="pm-muted" style={{ margin: '3px 0 0 101px' }}>
                          {below ? 'Below pass mark' : 'Close to the pass mark'} - {f.note}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>
        </>
      )}
    </div>
  );
}
