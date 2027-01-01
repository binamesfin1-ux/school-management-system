import { useMemo, useState } from 'react';
import Icon from '../../../components/Icon';

const GRADES = Array.from({ length: 12 }, (_, index) => index + 1);

function streamLabel(stream) {
  return stream || 'General';
}

function messageTone(message) {
  if (!message) return '';
  return message.type === 'error' ? 'set-inline-error' : 'set-inline-message success';
}

export default function AcademicRulesPanel({
  canEdit,
  subjects,
  subjectsLoading,
  subjectsError,
  onReloadSubjects,
  rules,
  savedRules,
  ruleErrors,
  rulesDirty,
  onRuleChange,
  onResetRules,
  onSaveRules,
  savingRules,
  ruleMessage,
  ees,
  eesDirty,
  onToggleEes,
  onBulkEes,
  onResetSubjects,
  onSaveSubjects,
  savingSubjects,
  subjectMessage,
  highlightGrade
}) {
  const [query, setQuery] = useState('');
  const [gradeFilter, setGradeFilter] = useState('all');
  const [streamFilter, setStreamFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');

  const gradeOptions = useMemo(() => (
    [...new Set(subjects.map((subject) => Number(subject.gradeLevel)).filter(Number.isFinite))]
      .sort((a, b) => a - b)
  ), [subjects]);

  const streamOptions = useMemo(() => (
    [...new Set(subjects.map((subject) => subject.stream || ''))]
      .sort((a, b) => streamLabel(a).localeCompare(streamLabel(b)))
  ), [subjects]);

  const visibleSubjects = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return subjects.filter((subject) => {
      if (needle && !String(subject.name || '').toLowerCase().includes(needle)) return false;
      if (gradeFilter !== 'all' && String(subject.gradeLevel) !== String(gradeFilter)) return false;
      if (streamFilter !== 'all' && (subject.stream || '') !== streamFilter) return false;
      const included = ees.has(subject._id);
      if (statusFilter === 'included' && !included) return false;
      if (statusFilter === 'excluded' && included) return false;
      return true;
    });
  }, [subjects, query, gradeFilter, streamFilter, statusFilter, ees]);

  const filtersActive = Boolean(query.trim())
    || gradeFilter !== 'all'
    || streamFilter !== 'all'
    || statusFilter !== 'all';

  const visibleIds = visibleSubjects.map((subject) => subject._id);
  const changedGrades = GRADES.filter((grade) => {
    const current = rules[grade];
    const saved = savedRules[grade];
    return String(current ?? '') !== String(saved ?? '');
  });

  function clearFilters() {
    setQuery('');
    setGradeFilter('all');
    setStreamFilter('all');
    setStatusFilter('all');
  }

  return (
    <section className="set-section" aria-labelledby="set-academic-title">
      <header className="set-section-head">
        <div>
          <span className="set-eyebrow">Academic policy</span>
          <h2 id="set-academic-title">Academic rules</h2>
          <p>Set the pass threshold for each grade and choose which subjects decide pass or fail.</p>
        </div>
        {!canEdit && <span className="set-pill set-pill-lock"><Icon name="eye" size={13} /> Read-only</span>}
      </header>

      <div className="set-card" id="set-pass-rules">
        <div className="set-card-head">
          <div>
            <h3>Pass rules by grade</h3>
            <p>The minimum percentage a student needs in a subject to pass it in that grade.</p>
          </div>
          <div className="set-card-status">
            {changedGrades.length > 0
              ? <span className="set-pill set-pill-amber">{changedGrades.length} unsaved</span>
              : <span className="set-pill set-pill-success">Saved</span>}
          </div>
        </div>

        <div className="set-callout info">
          <Icon name="info" size={16} />
          <p>
            Pass marks are percentages. Report cards, analytics, recommendations and the family portal read
            the saved value. Existing report-card snapshots are not rewritten when a rule changes.
          </p>
        </div>

        <div className="set-grade-grid">
          {GRADES.map((grade) => {
            const error = ruleErrors[grade];
            const changed = String(rules[grade] ?? '') !== String(savedRules[grade] ?? '');
            return (
              <div
                key={grade}
                id={`set-grade-${grade}`}
                tabIndex={-1}
                className={`set-grade-card${changed ? ' is-changed' : ''}${highlightGrade === grade ? ' is-highlighted' : ''}`}
              >
                <div className="set-grade-head">
                  <label htmlFor={`set-grade-${grade}-input`}>Grade {grade}</label>
                  {changed && <span className="set-dot" title="Unsaved change" aria-label="Unsaved change" />}
                </div>
                <div className={`set-grade-control${error ? ' has-error' : ''}`}>
                  <input
                    id={`set-grade-${grade}-input`}
                    type="number"
                    inputMode="numeric"
                    min={0}
                    max={100}
                    step={1}
                    value={rules[grade] ?? ''}
                    disabled={!canEdit}
                    aria-invalid={Boolean(error)}
                    aria-describedby={`set-grade-${grade}-hint`}
                    onChange={(event) => onRuleChange(grade, event.target.value)}
                  />
                  <span aria-hidden="true">%</span>
                </div>
                <div id={`set-grade-${grade}-hint`} className="set-grade-meta">
                  {error
                    ? <span className="set-inline-error">{error}</span>
                    : <span>Saved: {savedRules[grade] ?? '—'}%</span>}
                </div>
              </div>
            );
          })}
        </div>

        <div className="set-card-foot">
          <div className="set-foot-note">
            {ruleMessage
              ? <span className={messageTone(ruleMessage)} role="status">{ruleMessage.text || ruleMessage}</span>
              : !canEdit
                ? <span className="set-muted">The academic coordinator owns pass rules. The director can review them here.</span>
                : <span className="set-muted">Changes apply to future calculations after you save.</span>}
          </div>
          {canEdit && (
            <div className="set-action-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!rulesDirty || savingRules}
                onClick={onResetRules}
              >
                Reset
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!rulesDirty || savingRules || Object.keys(ruleErrors).length > 0}
                onClick={onSaveRules}
              >
                {savingRules ? 'Saving…' : 'Save pass rules'}
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="set-card" id="set-pass-fail-subjects">
        <div className="set-card-head">
          <div>
            <h3>Failing / pass-fail subjects</h3>
            <p>Choose which subjects determine a student&apos;s overall pass/fail status.</p>
          </div>
          <div className="set-card-status">
            {eesDirty
              ? <span className="set-pill set-pill-amber">Unsaved</span>
              : <span className="set-pill set-pill-success">Saved</span>}
          </div>
        </div>

        <div className={`set-callout ${ees.size === 0 ? 'warning' : 'info'}`}>
          <Icon name={ees.size === 0 ? 'alert' : 'info'} size={16} />
          <div>
            <strong>
              {ees.size === 0
                ? 'No subjects selected — the all-subjects fallback is active.'
                : `${ees.size} subject${ees.size === 1 ? '' : 's'} decide pass/fail.`}
            </strong>
            <p>
              {ees.size === 0
                ? 'When no subjects are selected, all of the student’s subjects are considered for pass/fail evaluation. Clear this selection only if that is the rule your school wants.'
                : 'Unselected subjects still contribute to academic averages and report cards according to the existing grading policy. They do not decide the overall pass/fail result.'}
            </p>
          </div>
        </div>

        <div className="set-toolbar">
          <div className="set-search-inline">
            <Icon name="search" size={15} />
            <input
              type="search"
              value={query}
              placeholder="Search subjects…"
              aria-label="Search subjects"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          <select value={gradeFilter} onChange={(event) => setGradeFilter(event.target.value)} aria-label="Filter subjects by grade">
            <option value="all">All grades</option>
            {gradeOptions.map((grade) => <option key={grade} value={grade}>Grade {grade}</option>)}
          </select>
          <select value={streamFilter} onChange={(event) => setStreamFilter(event.target.value)} aria-label="Filter subjects by stream">
            <option value="all">All streams</option>
            {streamOptions.map((stream) => <option key={stream || 'general'} value={stream}>{streamLabel(stream)}</option>)}
          </select>
          <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value)} aria-label="Filter subjects by participation">
            <option value="all">All subjects</option>
            <option value="included">Decides pass/fail</option>
            <option value="excluded">Average only</option>
          </select>
          {filtersActive && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button>
          )}
        </div>

        <div className="set-result-line">
          <span>
            Showing <strong>{visibleSubjects.length}</strong> of <strong>{subjects.length}</strong> subject configuration{subjects.length === 1 ? '' : 's'}.
          </span>
          {canEdit && visibleIds.length > 0 && (
            <span className="set-inline-actions">
              <button type="button" className="set-link" onClick={() => onBulkEes(visibleIds, true)}>Include visible</button>
              <button type="button" className="set-link" onClick={() => onBulkEes(visibleIds, false)}>Exclude visible</button>
            </span>
          )}
        </div>

        {subjectsLoading ? (
          <div className="set-table-loading"><span className="spinner" /></div>
        ) : subjectsError ? (
          <div className="set-empty-state" role="alert">
            <Icon name="alert" size={20} />
            <p>{subjectsError}</p>
            <button type="button" className="btn btn-outline btn-sm" onClick={onReloadSubjects}>Retry</button>
          </div>
        ) : subjects.length === 0 ? (
          <div className="set-empty-state">
            <Icon name="book" size={20} />
            <p>No subjects exist for this school yet. Add subjects in the curriculum page first.</p>
          </div>
        ) : visibleSubjects.length === 0 ? (
          <div className="set-empty-state">
            <Icon name="filter" size={20} />
            <p>No subjects match these filters.</p>
            <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button>
          </div>
        ) : (
          <div className="set-table-wrap">
            <table className="set-table">
              <thead>
                <tr>
                  <th scope="col" className="set-check-cell">
                    <span className="sr-only">Decides pass/fail</span>
                  </th>
                  <th scope="col">Subject</th>
                  <th scope="col">Grade</th>
                  <th scope="col">Stream</th>
                  <th scope="col">Current rule</th>
                </tr>
              </thead>
              <tbody>
                {visibleSubjects.map((subject) => {
                  const included = ees.has(subject._id);
                  return (
                    <tr key={subject._id} className={included ? 'is-included' : ''}>
                      <td className="set-check-cell">
                        <input
                          type="checkbox"
                          checked={included}
                          disabled={!canEdit}
                          aria-label={`${subject.name}, Grade ${subject.gradeLevel}: ${included ? 'decides pass or fail' : 'counts toward averages only'}`}
                          onChange={() => onToggleEes(subject._id)}
                        />
                      </td>
                      <td>
                        <span className="set-subject-name">{subject.name}</span>
                      </td>
                      <td>Grade {subject.gradeLevel}</td>
                      <td>{streamLabel(subject.stream)}</td>
                      <td>
                        {included
                          ? <span className="set-pill set-pill-success">Decides pass/fail</span>
                          : <span className="set-pill set-pill-neutral">Average only</span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="set-card-foot">
          <div className="set-foot-note">
            {subjectMessage
              ? <span className={messageTone(subjectMessage)} role="status">{subjectMessage.text || subjectMessage}</span>
              : !canEdit
                ? <span className="set-muted">Read-only. Only the academic coordinator can change subject participation.</span>
                : <span className="set-muted">Applying a selection writes the same decisive flag used by the marks engine.</span>}
          </div>
          {canEdit && (
            <div className="set-action-row">
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={!eesDirty || savingSubjects}
                onClick={onResetSubjects}
              >
                Reset
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={!eesDirty || savingSubjects}
                onClick={onSaveSubjects}
              >
                {savingSubjects ? 'Applying…' : 'Apply subject policy'}
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
