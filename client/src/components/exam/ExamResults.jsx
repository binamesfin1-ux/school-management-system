import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../Icon';
import { EmptyState, ErrorState } from '../ui/States';
import ExamInsights from './ExamInsights';
import { formatDay } from './examUtils';

function ResultCard({ entry }) {
  const released = entry.resultsReleased;
  const scored = entry.score !== null;
  const dateLabel = formatDay(entry.submittedAt || entry.startedAt);
  return (
    <div className="exam-result-card">
      <div className="exam-result-main">
        <div className="exam-result-title">{entry.title}</div>
        <div className="exam-result-sub">
          <span><Icon name="book" size={12} />{entry.subjectName || 'General'}</span>
          <span><Icon name="grad" size={12} />Grade {entry.gradeLevel}</span>
          {entry.semester && <span><Icon name="calendar" size={12} />Sem {entry.semester}</span>}
          {dateLabel && <span><Icon name="clock" size={12} />{dateLabel}</span>}
        </div>
        {scored && (
          <div className={`exam-score-bar ${entry.passed === 'Passed' ? 'is-pass' : 'is-fail'}`} aria-hidden="true">
            <span style={{ width: `${Math.max(0, Math.min(100, entry.score))}%` }} />
          </div>
        )}
      </div>

      <div className={`exam-result-score ${entry.passed === 'Passed' ? 'is-pass' : entry.passed === 'Failed' ? 'is-fail' : ''}`}>
        {scored ? (
          <>
            <strong>{entry.score}%</strong>
            <span>{entry.passed || 'Scored'}</span>
          </>
        ) : entry.status === 'in_progress' ? (
          <>
            <strong style={{ fontSize: 15 }}>—</strong>
            <span>In progress</span>
          </>
        ) : (
          <>
            <strong style={{ fontSize: 15 }}>—</strong>
            <span title={entry.resultsReleasedAt ? `Releases ${new Date(entry.resultsReleasedAt).toLocaleString()}` : 'Not released'}>
              Not released
            </span>
          </>
        )}
      </div>

      {released && (
        <Link to={`/student/exam-result/${entry.sessionId}`} className="btn btn-sm btn-outline">
          View
        </Link>
      )}
    </div>
  );
}

// The My Results tab. Results are grouped by academic year so a Grade 12 can
// still see what they sat years ago, and an unreleased paper shows its
// existence but never its mark.
export default function ExamResults({ years = [], meta = {}, loading = false, error = '', onRetry }) {
  const [yearFilter, setYearFilter] = useState('all');
  const [collapsed, setCollapsed] = useState({});

  const newest = years[0]?.academicYear;
  const isOpen = (year) => {
    const state = collapsed[year];
    if (state !== undefined) return state;
    return year === newest;
  };

  const toggle = (year) => setCollapsed(prev => ({ ...prev, [year]: !isOpen(year) }));

  const visibleYears = useMemo(
    () => (yearFilter === 'all' ? years : years.filter(y => y.academicYear === yearFilter)),
    [years, yearFilter]
  );

  if (error && years.length === 0) {
    return (
      <div className="glass panel">
        <ErrorState title="We couldn't load your results" message={error} onRetry={onRetry} />
      </div>
    );
  }

  if (years.length === 0) {
    return (
      <div className="glass card">
        <EmptyState
          icon="clipboardList"
          title="No exam results yet"
          hint="Once your teacher releases a paper you have sat, it will appear here — and stay for every future year."
        />
      </div>
    );
  }

  return (
    <>
      <div className="exam-toolbar">
        <div className="exam-section-title" style={{ fontSize: 14 }}>
          <Icon name="history" size={16} /> Your record
        </div>
        <div className="exam-toolbar-actions">
          <select
            value={yearFilter}
            onChange={(e) => setYearFilter(e.target.value)}
            aria-label="Filter by academic year"
            style={{ width: 'auto', minWidth: 180 }}
          >
            <option value="all">All academic years</option>
            {years.map((y) => (
              <option key={y.academicYear} value={y.academicYear}>{y.academicYear}</option>
            ))}
          </select>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onRetry} disabled={loading} aria-label="Refresh results">
            <Icon name="refresh" size={14} /> Refresh
          </button>
        </div>
      </div>

      {error && (
        <div className="exam-banner is-danger" role="alert">
          <span className="exam-banner-icon"><Icon name="alertCircle" size={16} /></span>
          <span className="exam-banner-body">Could not refresh. Showing the last loaded results. {error}</span>
        </div>
      )}

      <div className={`exam-results-layout${loading ? ' is-updating' : ''}`}>
        <div className="exam-results-main">
          {visibleYears.map((year) => {
            const open = yearFilter === 'all' ? isOpen(year.academicYear) : true;
            return (
              <section key={year.academicYear} className="exam-year">
                <button
                  type="button"
                  className="exam-year-head"
                  onClick={() => toggle(year.academicYear)}
                  aria-expanded={open}
                >
                  <span className="exam-year-heading">
                    <strong>{year.academicYear}</strong>
                    <span>
                      {year.examCount} {year.examCount === 1 ? 'exam' : 'exams'} · {year.releasedCount} released
                    </span>
                  </span>
                  <span className="exam-year-summary">
                    {year.average !== null ? (
                      <>
                        <span className="exam-year-average">{year.average}%</span>
                        {year.passed !== null && (
                          <span className={`tag ${year.passed === 'Passed' ? 'tag-green' : 'tag-red'}`}>
                            {year.passedCount}/{year.passedCount + year.failedCount} passed
                          </span>
                        )}
                      </>
                    ) : (
                      <span className="tag tag-amber">Nothing released yet</span>
                    )}
                    <span className={`exam-year-chevron${open ? ' is-open' : ''}`}>
                      <Icon name="chevronDown" size={16} />
                    </span>
                  </span>
                </button>

                {open && (
                  <div className="exam-year-body">
                    {year.exams.map((entry) => (
                      <ResultCard key={entry.sessionId} entry={entry} />
                    ))}
                  </div>
                )}
              </section>
            );
          })}
        </div>

        <ExamInsights years={years} meta={meta} />
      </div>
    </>
  );
}
