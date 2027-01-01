import { useEffect, useMemo, useState } from 'react';
import Icon from '../../../components/Icon';
import api from '../../../api';
import { ymd } from '../../../components/attendance/attendanceUtils';
import {
  EmptyState, InlineAlert, PanelSkeleton, ReportingPill, StatusPill, dateTime, pct
} from './attendanceShared';

const CLASS_STATUS_FILTERS = [
  { id: 'all', label: 'All' },
  { id: 'recorded', label: 'Recorded' },
  { id: 'present', label: 'Present' },
  { id: 'absent', label: 'Absent' },
  { id: 'late', label: 'Late' },
  { id: 'not_recorded', label: 'Not recorded' }
];

export default function ClassInspector({ options, focus, onOpenStudent, refreshSignal }) {
  const [draftDate, setDraftDate] = useState(focus?.date || ymd());
  const [draftGrade, setDraftGrade] = useState(focus?.grade != null ? String(focus.grade) : '');
  const [draftSection, setDraftSection] = useState(focus?.section || '');
  const [applied, setApplied] = useState(() => (
    focus?.grade != null && focus?.section
      ? { date: focus.date || ymd(), grade: String(focus.grade), section: focus.section }
      : null
  ));
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!focus?.nonce || focus.grade == null || !focus.section) return;
    const next = { date: focus.date || ymd(), grade: String(focus.grade), section: focus.section };
    setDraftDate(next.date);
    setDraftGrade(next.grade);
    setDraftSection(next.section);
    setData(null);
    setSearch('');
    setStatusFilter('all');
    setApplied(next);
    setPage(1);
  }, [focus?.nonce, focus?.grade, focus?.section, focus?.date]);

  useEffect(() => {
    if (!applied) return undefined;
    let live = true;
    setLoading(true);
    setError('');
    api.get('/features/attendance/class', {
      params: { date: applied.date, grade: applied.grade, section: applied.section }
    })
      .then((res) => { if (live) setData(res.data); })
      .catch((err) => { if (live) setError(err.response?.data?.error || 'Could not load this class register.'); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [applied, reloadKey, refreshSignal]);

  useEffect(() => {
    setPage(1);
  }, [search, statusFilter, applied]);

  const sections = useMemo(() => {
    if (!draftGrade) return [];
    return options?.sectionsByGrade?.[String(draftGrade)] || [];
  }, [options, draftGrade]);

  const chooseGrade = (value) => {
    setDraftGrade(value);
    const nextSections = options?.sectionsByGrade?.[String(value)] || [];
    setDraftSection(nextSections[0] || '');
  };

  const loadClass = () => {
    if (!draftDate || !draftGrade || !draftSection) return;
    setData(null);
    setApplied({ date: draftDate, grade: draftGrade, section: draftSection });
    setReloadKey(key => key + 1);
  };

  const records = data?.records || {};
  const rows = (data?.students || []).filter(student => {
    const meta = records[student.studentId];
    const status = meta?.status || '';
    if (statusFilter === 'recorded' && !status) return false;
    if (statusFilter === 'not_recorded' && status) return false;
    if (!['all', 'recorded', 'not_recorded'].includes(statusFilter) && status !== statusFilter) return false;
    if (search) {
      const haystack = `${student.firstName} ${student.lastName} ${student.studentId}`.toLowerCase();
      if (!haystack.includes(search.trim().toLowerCase())) return false;
    }
    return true;
  });
  const pageSize = 40;
  const pages = Math.max(1, Math.ceil(rows.length / pageSize));
  const visibleRows = rows.slice((page - 1) * pageSize, page * pageSize);

  useEffect(() => {
    if (page > pages) setPage(pages);
  }, [page, pages]);

  return (
    <div className="attw-class-inspector">
      <div className="attw-panel attw-inspector-filters">
        <div className="attw-panel-head">
          <div>
            <div className="attw-panel-title">Class register</div>
            <div className="attw-panel-sub">
              Inspect one class at a time. Unrecorded students are shown explicitly and are never counted absent.
            </div>
          </div>
          {data && <ReportingPill status={data.summary?.reportingStatus} />}
        </div>
        <div className="attw-filter-row">
          <label className="attw-field">
            <span>Date</span>
            <input type="date" value={draftDate} onChange={(event) => setDraftDate(event.target.value)} />
          </label>
          <label className="attw-field">
            <span>Grade</span>
            <select value={draftGrade} onChange={(event) => chooseGrade(event.target.value)}>
              <option value="">Choose grade</option>
              {(options?.grades || []).map(grade => (
                <option key={grade} value={grade}>Grade {grade}</option>
              ))}
            </select>
          </label>
          <label className="attw-field">
            <span>Section</span>
            <select value={draftSection} onChange={(event) => setDraftSection(event.target.value)}>
              <option value="">Choose section</option>
              {sections.map(section => (
                <option key={section} value={section}>Section {section}</option>
              ))}
            </select>
          </label>
          <button type="button" className="attw-button attw-button-primary" onClick={loadClass}
            disabled={!draftDate || !draftGrade || !draftSection || loading}>
            {loading ? <span className="attw-spinner" /> : <Icon name="search" size={15} />}
            {loading ? 'Loading' : 'Load register'}
          </button>
          {data && (
            <button type="button" className="attw-button attw-button-ghost" onClick={() => setReloadKey(key => key + 1)}>
              <Icon name="refresh" size={15} /> Refresh
            </button>
          )}
        </div>
      </div>

      {error && data && <InlineAlert tone="error">{error} Showing the last loaded register.</InlineAlert>}

      {!applied && !loading && (
        <div className="attw-panel">
          <EmptyState
            icon="clipboard"
            title="Choose a class to inspect its register"
            hint="Pick a date, grade and section. The inspector opens the live attendance rows, not a copy."
          />
        </div>
      )}

      {loading && !data && <PanelSkeleton rows={8} />}

      {applied && error && !data && !loading && (
        <div className="attw-panel">
          <EmptyState
            icon="alert"
            title="This class register could not load"
            hint={error}
            action={(
              <button type="button" className="attw-button" onClick={() => setReloadKey(key => key + 1)}>
                Try again
              </button>
            )}
          />
        </div>
      )}

      {applied && data && (
        <>
          <div className="attw-inspector-hero">
            <div>
              <div className="attw-inspector-title">
                Grade {data.filter?.grade ?? data.students[0]?.grade}
                {data.filter?.section ? ` · Section ${data.filter.section}` : ''}
              </div>
              <div className="attw-inspector-sub">{data.date} · {data.students.length} active students</div>
            </div>
            <div className="attw-inspector-chips">
              <span className="attw-chip attw-chip-muted">{data.summary?.recorded || 0} recorded</span>
              <span className="attw-chip attw-chip-green">{data.summary?.present || 0} present</span>
              <span className="attw-chip attw-chip-red">{data.summary?.absent || 0} absent</span>
              <span className="attw-chip attw-chip-amber">{data.summary?.late || 0} late</span>
              <span className="attw-chip attw-chip-blue">{pct(data.summary?.rate)} rate</span>
              {data.summary?.lastSubmittedAt && (
                <span className="attw-chip attw-chip-muted">Last saved {dateTime(data.summary.lastSubmittedAt)}</span>
              )}
            </div>
          </div>

          {data.readOnly && (
            <InlineAlert tone="info">
              Read-only oversight. Homeroom teachers record and correct attendance; director and academic accounts inspect the live register without editing it.
            </InlineAlert>
          )}

          {data.summary?.recorded === 0 && (
            <InlineAlert tone="info">
              No register has been submitted for this class on {data.date}. Every student below is “not recorded”, not absent.
            </InlineAlert>
          )}

          <div className="attw-panel attw-inspector-table-panel">
            <div className="attw-table-toolbar">
              <div className="attw-search">
                <Icon name="search" size={16} />
                <input
                  type="search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Search this class"
                  aria-label="Search students in this class"
                />
              </div>
              <div className="attw-segmented" role="group" aria-label="Filter students by attendance status">
                {CLASS_STATUS_FILTERS.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    className={statusFilter === option.id ? 'is-active' : ''}
                    aria-pressed={statusFilter === option.id}
                    onClick={() => setStatusFilter(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <span className="attw-toolbar-count">{rows.length} student{rows.length === 1 ? '' : 's'}</span>
            </div>

            {data.students.length === 0 ? (
              <EmptyState icon="users" title="No active students in this class" hint="Check the grade and section, or the active roster." />
            ) : rows.length === 0 ? (
              <EmptyState icon="search" title="No students match this view" hint="Clear the search or choose a different status filter." />
            ) : (
              <>
                <div className="attw-table-wrap">
                  <table className="attw-table attw-inspector-table">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>ID</th>
                        <th>Status</th>
                        <th>Reason</th>
                        <th>Recorded by</th>
                        <th>Last updated</th>
                        <th aria-label="Student history" />
                      </tr>
                    </thead>
                    <tbody>
                      {visibleRows.map(student => {
                        const meta = records[student.studentId];
                        return (
                          <tr key={student.studentId}>
                            <td>
                              <div className="attw-student-cell">
                                <span className="attw-avatar attw-avatar-sm">
                                  {`${student.firstName?.charAt(0) || ''}${student.lastName?.charAt(0) || ''}`.toUpperCase() || '?'}
                                </span>
                                <span>
                                  <strong>{student.firstName} {student.lastName}</strong>
                                  <small>{student.stream ? `${student.stream} stream` : 'Homeroom register'}</small>
                                </span>
                              </div>
                            </td>
                            <td>{student.studentId}</td>
                            <td>{meta?.status ? <StatusPill status={meta.status} /> : <span className="attw-chip attw-chip-muted">Not recorded</span>}</td>
                            <td className="attw-reason-cell">{meta?.reason || (meta?.status ? <span className="text-muted">No reason recorded</span> : <span className="text-muted">—</span>)}</td>
                            <td>{meta?.recordedBy || <span className="text-muted">—</span>}</td>
                            <td className="attw-nowrap">{meta?.updatedAt ? dateTime(meta.updatedAt) : <span className="text-muted">—</span>}</td>
                            <td>
                              <button
                                type="button"
                                className="attw-icon-button"
                                aria-label={`View attendance history for ${student.firstName} ${student.lastName}`}
                                onClick={() => onOpenStudent(student.studentId, `${student.firstName} ${student.lastName}`)}
                              >
                                <Icon name="history" size={16} />
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {pages > 1 && (
                  <div className="attw-pagination">
                    <span>Page {page} of {pages}</span>
                    <div>
                      <button type="button" className="attw-button attw-button-ghost" disabled={page <= 1}
                        onClick={() => setPage(current => Math.max(1, current - 1))}>
                        <Icon name="chevronLeft" size={15} /> Previous
                      </button>
                      <button type="button" className="attw-button attw-button-ghost" disabled={page >= pages}
                        onClick={() => setPage(current => Math.min(pages, current + 1))}>
                        Next <Icon name="chevronRight" size={15} />
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}
