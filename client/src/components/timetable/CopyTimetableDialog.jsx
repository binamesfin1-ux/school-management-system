import { useMemo, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';

function classKey(row) {
  return `${row.gradeLevel}|${row.section}|${row.stream || ''}`;
}

function classLabel(row) {
  if (!row) return '';
  return `Grade ${row.gradeLevel}${row.section ? ` / ${row.section}` : ''}${row.stream ? ` / ${row.stream}` : ''}`;
}

export default function CopyTimetableDialog({
  open, options, current, preview, previewing, saving, error, onClose, onPreview, onCopy, onInvalidate
}) {
  const classes = useMemo(() => options?.classes || [], [options?.classes]);
  const years = options?.academicYears || [];
  const currentKey = current ? `${current.gradeLevel}|${current.section}|${current.stream || ''}` : '';
  const [sourceKey, setSourceKey] = useState(currentKey || (classes[0] ? classKey(classes[0]) : ''));
  const [destKey, setDestKey] = useState('');
  const [sourceYear, setSourceYear] = useState(current?.academicYearId || options?.currentAcademicYearId || '');
  const [destYear, setDestYear] = useState(current?.academicYearId || options?.currentAcademicYearId || '');
  const [mode, setMode] = useState('merge');
  const [confirmed, setConfirmed] = useState(false);

  const source = useMemo(() => classes.find((row) => classKey(row) === sourceKey) || null, [classes, sourceKey]);
  const destination = useMemo(() => classes.find((row) => classKey(row) === destKey) || null, [classes, destKey]);
  const destinationOptions = classes.filter((row) => classKey(row) !== sourceKey);

  const buildBody = () => ({
    sourceAcademicYearId: sourceYear,
    sourceGradeLevel: source?.gradeLevel,
    sourceSection: source?.section,
    destinationAcademicYearId: destYear,
    destinationGradeLevel: destination?.gradeLevel,
    destinationSection: destination?.section,
    destinationStream: destination?.stream || '',
    mode
  });

  const canPreview = !!source && !!destination && sourceKey !== destKey;
  const hasConflicts = (preview?.conflicts?.length || 0) > 0;
  const canCopy = canPreview && preview && !hasConflicts
    && (preview.destinationCount === 0 || confirmed);

  const footer = (
    <div className="tt-modal-actions">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving || previewing}>Cancel</button>
      <div className="tt-modal-actions-right">
        <button type="button" className="btn btn-outline" onClick={() => onPreview(buildBody())} disabled={!canPreview || previewing || saving}>
          {previewing ? 'Checking…' : 'Preview copy'}
        </button>
        <button type="button" className="btn btn-primary" onClick={() => onCopy({ ...buildBody(), confirm: confirmed, skipIncompatible: true })} disabled={!canCopy || saving}>
          {saving ? 'Copying…' : 'Copy timetable'}
        </button>
      </div>
    </div>
  );

  return (
    <Modal open={open} onClose={onClose} title="Copy a timetable" maxWidth={760} footer={footer}>
      <div className="tt-dialog-intro">
        <div className="tt-dialog-class">
          <span className="tt-eyebrow">Reuse a proven week</span>
          <strong>Copy lessons into another class or academic year</strong>
        </div>
        <span className="tt-dialog-note">Existing destination lessons are never overwritten without confirmation.</span>
      </div>

      {error && (
        <div className="tt-inline-alert is-error" role="alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>
      )}

      <div className="tt-copy-grid">
        <section className="tt-copy-panel">
          <span className="tt-eyebrow">Source</span>
          <label className="field">
            <span>Academic year</span>
            <select value={sourceYear} onChange={(event) => { setSourceYear(event.target.value); onInvalidate?.(); }}>
              {years.map((year) => <option key={year._id} value={year._id}>{year.name}{year.isCurrent ? ' · current' : ''}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Class</span>
            <select value={sourceKey} onChange={(event) => { setSourceKey(event.target.value); setConfirmed(false); onInvalidate?.(); }}>
              <option value="">Choose a source class…</option>
              {classes.map((row) => <option key={classKey(row)} value={classKey(row)}>{classLabel(row)}</option>)}
            </select>
          </label>
        </section>

        <section className="tt-copy-panel">
          <span className="tt-eyebrow">Destination</span>
          <label className="field">
            <span>Academic year</span>
            <select value={destYear} onChange={(event) => { setDestYear(event.target.value); setConfirmed(false); onInvalidate?.(); }}>
              {years.map((year) => <option key={year._id} value={year._id}>{year.name}{year.isCurrent ? ' · current' : ''}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Class</span>
            <select value={destKey} onChange={(event) => { setDestKey(event.target.value); setConfirmed(false); onInvalidate?.(); }}>
              <option value="">Choose a destination class…</option>
              {destinationOptions.map((row) => <option key={classKey(row)} value={classKey(row)}>{classLabel(row)}</option>)}
            </select>
          </label>
        </section>
      </div>

      <div className="tt-copy-mode" role="radiogroup" aria-label="Copy mode">
        <label className={mode === 'merge' ? 'is-active' : ''}>
          <input type="radio" name="copy-mode" checked={mode === 'merge'} onChange={() => { setMode('merge'); setConfirmed(false); onInvalidate?.(); }} />
          <span><strong>Merge</strong><small>Keep destination lessons; fill empty slots from the source.</small></span>
        </label>
        <label className={mode === 'replace' ? 'is-active' : ''}>
          <input type="radio" name="copy-mode" checked={mode === 'replace'} onChange={() => { setMode('replace'); setConfirmed(false); onInvalidate?.(); }} />
          <span><strong>Replace</strong><small>Remove the destination week and copy the source schedule.</small></span>
        </label>
      </div>

      {preview && (
        <div className="tt-copy-preview">
          <div className="tt-copy-summary">
            <div><span>Source lessons</span><strong>{preview.sourceCount}</strong></div>
            <div><span>Can copy</span><strong>{preview.copyable}</strong></div>
            <div><span>Destination lessons</span><strong>{preview.destinationCount}</strong></div>
            <div><span>Conflicts</span><strong className={hasConflicts ? 'is-danger' : ''}>{preview.conflicts.length}</strong></div>
          </div>

          {preview.destinationCount > 0 && (
            <label className="tt-check-row is-warning">
              <input type="checkbox" checked={confirmed} onChange={(event) => setConfirmed(event.target.checked)} />
              <span>
                <strong>I understand the destination already has {preview.destinationCount} lesson{preview.destinationCount === 1 ? '' : 's'}.</strong>
                <small>{mode === 'replace' ? 'They will be removed and replaced by the source week.' : 'Only empty destination slots will be filled.'}</small>
              </span>
            </label>
          )}

          {hasConflicts && (
            <div className="tt-inline-alert is-error">
              <Icon name="alertCircle" size={16} />
              <div>
                <strong>Resolve these conflicts before copying</strong>
                <ul>
                  {preview.conflicts.slice(0, 8).map((conflict, index) => (
                    <li key={`${conflict.type}-${index}`}>
                      {conflict.type.replace(/_/g, ' ')}: {conflict.entry?.subjectName || 'lesson'} with {conflict.entry?.teacherName || conflict.entry?.room || 'another class'} on day {conflict.entry?.day}, period {conflict.entry?.period}.
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {preview.incompatible.length > 0 && (
            <div className="tt-inline-alert is-warning">
              <Icon name="alertTriangle" size={16} />
              <div>
                <strong>{preview.incompatible.length} lesson{preview.incompatible.length === 1 ? '' : 's'} cannot be copied</strong>
                <ul>
                  {preview.incompatible.slice(0, 8).map((row) => (
                    <li key={row.entry?._id || row.reason}>{row.entry?.subjectName || 'Lesson'}: {row.reason}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          {preview.skipped.length > 0 && (
            <div className="tt-inline-alert is-info">
              <Icon name="info" size={16} />
              <div>
                <strong>{preview.skipped.length} occupied slot{preview.skipped.length === 1 ? '' : 's'} will be kept</strong>
                <small>Merge mode leaves existing destination lessons untouched.</small>
              </div>
            </div>
          )}

          {!hasConflicts && preview.copyable > 0 && (
            <div className="tt-copy-list">
              {preview.proposed.slice(0, 12).map((row, index) => (
                <div key={`${row.day}-${row.period}-${index}`} className="tt-copy-list-row">
                  <span>Day {row.day} · P{row.period}</span>
                  <strong>{row.subjectName}</strong>
                  <small>{row.teacherName || 'No teacher'}{row.room ? ` · ${row.room}` : ''}</small>
                </div>
              ))}
              {preview.proposed.length > 12 && <span className="tt-copy-more">+{preview.proposed.length - 12} more lessons</span>}
            </div>
          )}
        </div>
      )}
    </Modal>
  );
}
