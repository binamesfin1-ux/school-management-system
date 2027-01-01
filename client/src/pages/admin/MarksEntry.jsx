import { useState, useEffect, useMemo } from 'react';
import { useAuth } from '../../context/AuthContext';
import api from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import '../pages.css';
import './marksEntry.css';

function normalizeClass(row) {
  return {
    grade: Number(row.grade ?? row.gradeLevel),
    section: row.section || '',
    stream: row.stream || '',
    studentCount: Number(row.studentCount || 0)
  };
}

function classKey(row) {
  return `${row.grade}|${row.section}|${row.stream || ''}`;
}

// The stream dropdown needs a value that is distinct from "nothing chosen yet"
// while still allowing a class with no stream (value '') to be opened.
const NO_STREAM = '__none__';
const streamOptionValue = (value) => (value ? value : NO_STREAM);
const streamFromOption = (value) => (value === NO_STREAM ? '' : value);

export default function MarksEntry() {
  const { session } = useAuth();
  const [students, setStudents] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [marks, setMarks] = useState({});
  const [classes, setClasses] = useState([]);
  const [requireSelection, setRequireSelection] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [grade, setGrade] = useState('');
  const [section, setSection] = useState('');
  const [stream, setStream] = useState(null);
  const [semester, setSemester] = useState('1');
  const [academicYear, setAcademicYear] = useState('');
  const [autoStatus, setAutoStatus] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [error, setError] = useState('');
  const [importOpen, setImportOpen] = useState(false);
  const [importFile, setImportFile] = useState(null);
  const [importing, setImporting] = useState(false);
  const [importError, setImportError] = useState('');
  const [importResult, setImportResult] = useState(null);

  const isHomeroom = session?.role === 'homeroom_teacher';
  const isDirector = session?.role === 'admin' || session?.role === 'director';
  const isAcademic = session?.role === 'academics';
  const isSubjectTeacher = session?.role === 'subject_teacher';

  const loadSheet = (g, s, sem, yr, st = null) => {
    setLoading(true);
    setSaveMsg('');
    setError('');
    const params = { grade: g, section: s, semester: sem, academicYear: yr };
    // Omit the stream when the caller has not chosen one so the server can
    // infer it from a single-class section, or ask which stream to open.
    if (st !== null && st !== undefined) params.stream = st;
    api.get('/admin/marks-entry/sheet', { params }).then((res) => {
      const rows = (res.data.classOptions || res.data.allowedClasses || [])
        .map(normalizeClass)
        .filter((row) => Number.isFinite(row.grade));
      const catalogue = rows.length ? rows : classes;
      if (rows.length) setClasses(rows);
      if (g && s) {
        const matches = catalogue.filter(
          (row) => String(row.grade) === String(g) && String(row.section) === String(s)
        );
        if (matches.length === 1) setStream(matches[0].stream);
        else if (st !== null && st !== undefined) setStream(st);
      }
      setStudents(res.data.students || []);
      setSubjects(res.data.subjects || []);
      setMarks(res.data.marks || {});
      setRequireSelection(!!res.data.requireSelection);
      setAutoStatus(res.data.autoStatus || []);
      if (res.data.requireSelection) {
        setStudents([]);
        setSubjects([]);
        setMarks({});
        setAutoStatus([]);
        setPickerOpen(true);
      } else if (g && s) {
        setPickerOpen(false);
      }
    }).catch((err) => {
      setError(err.response?.data?.error || 'Failed to load sheet.');
      setStudents([]);
      setSubjects([]);
      setMarks({});
    }).finally(() => setLoading(false));
  };

  useEffect(() => {
    let alive = true;
    if (session?.role === 'subject_teacher') {
      setLoading(false);
      return undefined;
    }
    api.get('/academic/current')
      .then((res) => {
        if (!alive) return;
        const year = res.data?.academicYear || null;
        if (!year) {
          setError('No current academic year is configured. Marks entry is unavailable until the Academics team activates one.');
          setLoading(false);
          return;
        }
        setAcademicYear(year.name);
        if (session?.role === 'homeroom_teacher' && session.homeroom_grade && session.homeroom_section) {
          const g = String(session.homeroom_grade);
          setGrade(g);
          setSection(session.homeroom_section);
          loadSheet(g, session.homeroom_section, '1', year.name);
        } else {
          // Directors, the academic coordinator and multi-class homeroom
          // teachers start on the class picker. The server returns the class
          // catalogue without a mixed-grade roster or subject list.
          loadSheet('', '', '1', year.name);
        }
      })
      .catch((err) => {
        if (!alive) return;
        setError(err.response?.data?.error || 'The current academic year could not be loaded. Refresh to try again.');
        setLoading(false);
      });
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const gradeOptions = useMemo(
    () => [...new Set(classes.map((row) => row.grade))].sort((a, b) => a - b),
    [classes]
  );
  const sectionOptions = useMemo(
    () => [...new Set(
      classes
        .filter((row) => String(row.grade) === String(grade))
        .map((row) => row.section)
    )].sort((a, b) => String(a).localeCompare(String(b))),
    [classes, grade]
  );
  const streamOptions = useMemo(
    () => [...new Set(
      classes
        .filter((row) => String(row.grade) === String(grade) && String(row.section) === String(section))
        .map((row) => row.stream)
    )].sort((a, b) => String(a).localeCompare(String(b))),
    [classes, grade, section]
  );
  const selectedClass = useMemo(() => {
    if (!grade || !section) return null;
    const matches = classes.filter((row) => (
      String(row.grade) === String(grade) && String(row.section) === String(section)
    ));
    if (stream !== null) {
      return matches.find((row) => String(row.stream || '') === String(stream)) || null;
    }
    return matches.length === 1 ? matches[0] : null;
  }, [classes, grade, section, stream]);
  const groupedClasses = useMemo(() => {
    const byGrade = new Map();
    for (const row of classes) {
      if (!byGrade.has(row.grade)) byGrade.set(row.grade, []);
      byGrade.get(row.grade).push(row);
    }
    return [...byGrade.entries()]
      .sort(([a], [b]) => a - b)
      .map(([gradeLevel, rows]) => ({
        gradeLevel,
        sections: rows.sort((a, b) => (
          String(a.section).localeCompare(String(b.section))
          || String(a.stream).localeCompare(String(b.stream))
        ))
      }));
  }, [classes]);

  const chooseClass = (row) => {
    const nextGrade = String(row.grade);
    setGrade(nextGrade);
    setSection(row.section);
    setStream(row.stream);
    loadSheet(nextGrade, row.section, semester, academicYear, row.stream);
  };

  const streamsFor = (gradeValue, sectionValue) => [...new Set(
    classes
      .filter((row) => (
        String(row.grade) === String(gradeValue) && String(row.section) === String(sectionValue)
      ))
      .map((row) => row.stream || '')
  )].sort((a, b) => String(a).localeCompare(String(b)));

  const handleGradeChange = (value) => {
    const first = classes.find((row) => String(row.grade) === String(value));
    const nextSection = first?.section || '';
    const streams = value && nextSection ? streamsFor(value, nextSection) : [];
    setGrade(value);
    setSection(nextSection);
    setStream(streams.length === 1 ? streams[0] : null);
  };

  const handleSectionChange = (value) => {
    const streams = grade && value ? streamsFor(grade, value) : [];
    setSection(value);
    setStream(streams.length === 1 ? streams[0] : null);
  };

  const needsStream = Boolean(grade && section && streamOptions.length > 1 && stream === null);

  const changeClass = () => {
    if (needsStream) {
      setError('Choose a stream for this section before opening it.');
      return;
    }
    setError('');
    const chosenStream = stream !== null
      ? stream
      : (streamOptions.length === 1 ? streamOptions[0] : undefined);
    loadSheet(grade, section, semester, academicYear, chosenStream);
  };

  const changeSemester = (val) => {
    setSemester(val);
    if (grade && section) loadSheet(grade, section, val, academicYear, stream);
    else loadSheet('', '', val, academicYear);
  };

  const setCell = (studentId, subjectId, value) => {
    const key = `${studentId}|${subjectId}`;
    // Marks now come back as an object carrying provenance; keep that shape so
    // the source badge stays correct while the teacher types over it.
    setMarks(prev => {
      const existing = prev[key];
      const base = (existing && typeof existing === 'object') ? existing : {};
      return {
        ...prev,
        [key]: {
          ...base,
          score: value,
          manualScore: value === '' ? null : value,
          scoreSource: value === '' ? 'none' : 'manual'
        }
      };
    });
  };

  const cellValue = (studentId, subjectId) => {
    const m = marks[`${studentId}|${subjectId}`];
    if (m === undefined || m === null) return '';
    if (typeof m === 'object') return m.manualScore ?? m.score ?? '';
    return m;
  };

  const cellMeta = (studentId, subjectId) => {
    const m = marks[`${studentId}|${subjectId}`];
    return (m && typeof m === 'object') ? m : null;
  };

  const autoFor = (subjectId) => autoStatus.find(a => a.subjectId === subjectId) || null;

  const saveAll = async () => {
    if (!academicYear) { setSaveMsg('No current academic year is configured.'); return; }
    if (!grade || !section) { setSaveMsg('Select grade and section first.'); return; }
    setSaving(true);
    setSaveMsg('');
    const rows = students.map(s => {
      const m = {};
      subjects.forEach(sub => {
        const raw = cellValue(s.studentId, sub._id);
        if (raw !== undefined && raw !== null && raw !== '') m[sub._id] = raw;
      });
      return { studentId: s.studentId, marks: m };
    }).filter(r => Object.keys(r.marks).length > 0);
    try {
      const res = await api.post('/admin/marks-entry/batch', {
        grade: Number(grade), section, semester: Number(semester), academicYear, rows
      });
      const autoCount = autoStatus.filter(a => a.autoCalculated).length;
      setSaveMsg(
        `Saved ${res.data.saved} score(s) for ${semester === '1' ? 'Semester 1' : 'Semester 2'}.`
        + (autoCount ? ` ${autoCount} subject(s) also calculate automatically from exams.` : '')
      );
      // Reload so exam-derived values and source badges refresh from the server.
      loadSheet(grade, section, semester, academicYear, stream);
    } catch (err) {
      setSaveMsg(err.response?.data?.error || 'Failed to save.');
    } finally {
      setSaving(false);
    }
  };

  const openImport = () => {
    setImportFile(null);
    setImportError('');
    setImportResult(null);
    setImportOpen(true);
  };

  const handleImport = async (e) => {
    e.preventDefault();
    if (!importFile) { setImportError('Choose a CSV file first.'); return; }
    setImporting(true);
    setImportError('');
    setImportResult(null);
    const fd = new FormData();
    fd.append('file', importFile);
    fd.append('semester', semester);
    fd.append('academicYear', academicYear);
    try {
      const res = await api.post('/admin/marks/import', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      setImportResult(res.data);
      // Refresh the grid so any row just imported shows up immediately.
      if (grade && section) loadSheet(grade, section, semester, academicYear, stream);
    } catch (err) {
      setImportError(err.response?.data?.error || 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  if (isSubjectTeacher) {
    return (
      <div className="page fade-in">
        <div className="empty" style={{ paddingTop: 80 }}>
          <Icon name="shield" size={48} style={{ marginBottom: 16, color: 'var(--danger)' }} />
          <div style={{ fontSize: 18, fontWeight: 600, marginBottom: 8 }}>Homeroom Teachers Only</div>
          <div className="text-muted">Marks entry is available only to homeroom teachers for the class assigned to them.</div>
        </div>
      </div>
    );
  }

  const roleNote = isHomeroom
    ? 'You can enter marks only for your assigned class.'
    : isDirector
      ? 'Director — read-only view. Teachers and the academic coordinator enter marks.'
      : isAcademic
        ? 'Academic coordinator — choose a class, then enter marks for that grade and section.'
        : 'Choose a class, then enter marks for that grade and section.';

  const showPicker = pickerOpen || requireSelection || (!loading && !students.length);

  return (
    <div className="page fade-in">
      <div className="page-head">
        <h2 className="page-title" style={{ marginBottom: 0 }}>Marks Entry — Class Spreadsheet</h2>
        <div className="text-muted" style={{ fontSize: 13 }}>{roleNote}</div>
      </div>

      <div className="glass panel mb-4">
        <div className="filters">
          <select value={semester} onChange={e => changeSemester(e.target.value)}>
            <option value="1">Semester 1</option>
            <option value="2">Semester 2</option>
          </select>
          <input style={{ width: 140 }} placeholder="Current year" value={academicYear} readOnly aria-readonly="true" title="The current academic year is assigned by the server." />
          {selectedClass && (
            <span className="ms-class-pill">
              <Icon name="users" size={14} />
              Grade {selectedClass.grade} · {selectedClass.section || 'No section'}
              {selectedClass.stream ? ` · ${selectedClass.stream}` : ''}
              <strong>{students.length} students</strong>
            </span>
          )}
          <button type="button" className="btn btn-outline btn-sm" onClick={() => setPickerOpen((open) => !open)}>
            <Icon name="layers" size={14} /> {showPicker ? 'Hide classes' : 'Switch class'}
          </button>
          {!isDirector && (
            <button className="btn btn-outline btn-sm flex items-center gap-2" onClick={openImport} disabled={!academicYear}>
              <Icon name="upload" size={14} /> Import CSV
            </button>
          )}
        </div>
      </div>

      {error && <div className="glass panel mb-4" style={{ borderColor: 'var(--danger)' }}><div className="error-text">{error}</div></div>}

      {showPicker && (
        <div className="glass panel mb-4 ms-picker">
          <div className="ms-picker-head">
            <div>
              <div className="panel-title" style={{ marginBottom: 2 }}>Choose a class</div>
              <div className="text-muted" style={{ fontSize: 13 }}>
                Classes are grouped by grade and section. Subjects and students load only for the class you open.
              </div>
            </div>
            <div className="filters" style={{ margin: 0 }}>
              <select value={grade} onChange={e => handleGradeChange(e.target.value)} aria-label="Grade">
                <option value="">Grade</option>
                {gradeOptions.map(g => <option key={g} value={g}>Grade {g}</option>)}
              </select>
              <select value={section} onChange={e => handleSectionChange(e.target.value)} aria-label="Section">
                <option value="">Section</option>
                {sectionOptions.map(s => <option key={s || 'none'} value={s}>{s || 'No section'}</option>)}
              </select>
              {streamOptions.length > 1 && (
                <select
                  value={stream === null ? '' : streamOptionValue(stream)}
                  onChange={e => setStream(e.target.value === '' ? null : streamFromOption(e.target.value))}
                  aria-label="Stream"
                >
                  <option value="">Choose stream</option>
                  {streamOptions.map(st => (
                    <option key={streamOptionValue(st)} value={streamOptionValue(st)}>{st || 'General'}</option>
                  ))}
                </select>
              )}
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={changeClass}
                disabled={!grade || !section || !academicYear || needsStream}
              >
                Open class
              </button>
            </div>
          </div>

          {groupedClasses.length === 0 ? (
            <div className="empty" style={{ padding: '18px 0' }}>No students or class sections were found for this school.</div>
          ) : (
            <div className="ms-class-groups">
              {groupedClasses.map((group) => (
                <div key={group.gradeLevel} className="ms-class-group">
                  <div className="ms-class-grade">
                    <span>Grade {group.gradeLevel}</span>
                    <small>{group.sections.reduce((total, row) => total + row.studentCount, 0)} students</small>
                  </div>
                  <div className="ms-class-sections">
                    {group.sections.map((row) => {
                      const active = stream !== null && classKey(row) === classKey({
                        grade: Number(grade), section, stream
                      });
                      return (
                        <button
                          type="button"
                          key={classKey(row)}
                          className={`ms-class-chip${active ? ' is-active' : ''}`}
                          onClick={() => chooseClass(row)}
                        >
                          <span>{row.section || 'No section'}{row.stream ? ` · ${row.stream}` : ''}</span>
                          <small>{row.studentCount} students</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {loading ? (
        <div className="spinner" />
      ) : students.length === 0 || subjects.length === 0 ? (
        <div className="glass panel">
          <div className="empty">
            {needsStream
              ? 'Choose a stream for this section above to open its marks sheet.'
              : grade && section
                ? 'No students or subjects found for this class.'
                : 'Choose a grade and section above to open its marks sheet.'}
          </div>
        </div>
      ) : (
        <div className="glass panel">
          <div className="ms-sheet-head">
            <div>
              <div className="panel-title" style={{ marginBottom: 2 }}>
                Grade {grade} · {section || 'No section'}{stream ? ` · ${stream}` : ''}
              </div>
              <div className="text-muted" style={{ fontSize: 13 }}>
                {students.length} students · {subjects.length} subjects · {semester === '1' ? 'Semester 1' : 'Semester 2'}
              </div>
            </div>
            <span className="ms-class-pill">
              <Icon name="clipboardList" size={14} />
              {isDirector ? 'Read-only oversight' : 'Editable class sheet'}
            </span>
          </div>
          <div className="table-wrap">
            <table className="ms-table">
              <thead>
                <tr>
                  <th className="ms-id">Student</th>
                  {subjects.map(sub => {
                    const auto = autoFor(sub._id);
                    return (
                      <th key={sub._id} className={sub.isEes ? 'ms-ees' : ''}>
                        {sub.name}
                        {sub.isEes ? <span className="ms-ees-tag">Decisive</span> : null}
                        {auto?.autoCalculated ? (
                          <span className="ms-auto-tag" title={`Calculated automatically from ${auto.contributingCount} exam(s). Manual entry still works and overrides this.`}>
                            Auto
                          </span>
                        ) : auto && auto.examCount > 0 ? (
                          <span className="ms-auto-tag ms-auto-off" title={`${auto.contributingCount} of ${auto.examCount} exam(s) count toward the mark, so manual entry is expected.`}>
                            Partial
                          </span>
                        ) : null}
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {students.map(student => (
                  <tr key={student._id}>
                    <td className="ms-id">
                      <div className="ms-student">{student.firstName} {student.lastName}</div>
                      <div className="ms-student-id">{student.studentId}</div>
                    </td>
                    {subjects.map(sub => {
                      const meta = cellMeta(student.studentId, sub._id);
                      const examScore = meta?.examScore;
                      const auto = autoFor(sub._id);
                      const source = meta?.scoreSource;
                      return (
                        <td key={sub._id}>
                          <input
                            className={`ms-cell${source === 'exam' ? ' ms-cell-auto' : ''}`}
                            type="number"
                            min={0} max={100}
                            placeholder="—"
                            readOnly={isDirector}
                            value={cellValue(student.studentId, sub._id)}
                            onChange={e => setCell(student.studentId, sub._id, e.target.value)}
                            title={
                              source === 'exam'
                                ? `Auto-calculated: ${examScore}${meta?.examContributors?.length ? ` from ${meta.examContributors.map(c => `${c.title} (${c.score})`).join(', ')}` : ''}. Type a value to override.`
                                : source === 'manual'
                                  ? 'Entered manually. Clear the cell to fall back to the exam result.'
                                  : auto?.autoCalculated
                                    ? 'Auto-calculated from exams. Manual entry is optional.'
                                    : ''
                            }
                          />
                          {source === 'exam' && <div className="ms-cell-note">from exam</div>}
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {isDirector ? (
            <div className="text-muted" style={{ marginTop: 12, fontSize: 13 }}>
              You're viewing marks read-only. Only teachers and the academic coordinator can enter or edit marks.
            </div>
          ) : (
            <div className="flex items-center gap-3 mt-3">
              <button className="btn btn-success" onClick={saveAll} disabled={saving || !grade || !section || !academicYear}>
                {saving ? 'Saving...' : 'Save All Marks'}
              </button>
              {saveMsg && <span className={saveMsg.includes('Failed') || saveMsg.includes('first') ? 'error-text' : 'success-text'}>{saveMsg}</span>}
            </div>
          )}
        </div>
      )}

      <Modal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        title="Import Marks CSV"
        footer={
          <>
            <button className="btn btn-ghost btn-sm" onClick={() => setImportOpen(false)}>Close</button>
            <button className="btn btn-primary btn-sm" onClick={handleImport} disabled={importing || !academicYear}>
              {importing ? 'Importing...' : 'Import CSV'}
            </button>
          </>
        }
      >
        <form onSubmit={handleImport}>
          <div className="flex flex-col gap-3">
            <div>
              <label className="lb">CSV File</label>
              <input
                type="file"
                accept=".csv,.txt"
                onChange={(e) => setImportFile(e.target.files[0])}
                required
              />
            </div>
            <p className="text-muted" style={{ fontSize: 13, margin: 0 }}>
              Headers: Student ID, Subject, Score, Semester, Acad Year (the marks sheet from Export Data imports
              unchanged). Blank Semester/Acad Year columns use the semester and year chosen on this page. Rows
              whose score is calculated from exams are skipped so they stay attached to their exams, and rows
              that fail are reported without stopping the rest of the file.
            </p>
            {importError && <div className="error-text">{importError}</div>}
            {importResult && (
              <div className="glass" style={{ padding: 12, fontSize: 14 }}>
                <div>
                  <span className="tag tag-green">Imported {importResult.imported}</span>{' '}
                  {(importResult.updated || 0) > 0 && <span className="tag tag-green">Updated {importResult.updated}</span>}{' '}
                  {(importResult.skipped || 0) > 0 && <span className="tag tag-amber">Skipped {importResult.skipped}</span>}{' '}
                  <span className="tag tag-red">Failed {importResult.failed}</span>
                </div>
                {importResult.errors?.length > 0 && (
                  <ul className="list" style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', maxHeight: 140, overflow: 'auto' }}>
                    {importResult.errors.map((er, i) => (
                      <li key={i} className="error-text" style={{ fontSize: 13, padding: '3px 0' }}>
                        Row {er.row}: {er.message}
                      </li>
                    ))}
                  </ul>
                )}
                {importResult.notes?.length > 0 && (
                  <ul className="list" style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', maxHeight: 140, overflow: 'auto' }}>
                    {importResult.notes.map((n, i) => (
                      <li key={i} className="text-muted" style={{ fontSize: 13, padding: '3px 0' }}>
                        Row {n.row}: {n.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </form>
      </Modal>
    </div>
  );
}
