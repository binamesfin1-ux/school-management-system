import { useMemo, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import {
  DAY_NAMES, dayName, formatTimeRange, lessonPeriods, periodLabel, subjectsForClass, teacherAssignmentFor
} from './timetableUtils';

export default function LessonDialog({
  open,
  mode,
  entry,
  context,
  config,
  subjects,
  teachers,
  assignments,
  rooms,
  initialForm,
  saving,
  error,
  fieldErrors = {},
  onClose,
  onSave,
  onDelete,
  onDuplicate
}) {
  const [form, setForm] = useState(initialForm);
  const [availability, setAvailability] = useState({ teacherConflicts: [], roomConflicts: [], classConflicts: [] });
  const [checking, setChecking] = useState(false);
  const [initialJson] = useState(() => JSON.stringify(initialForm));
  const [roomMode, setRoomMode] = useState(
    entry?.roomId || (rooms?.length && !entry?.room) ? 'catalog' : 'custom'
  );

  const dayOptions = (config?.days || []).map((name) => ({ name, number: DAY_NAMES.indexOf(name) + 1 }));
  const periods = lessonPeriods(config);
  const selectedPeriod = periods.find((period) => Number(period.number) === Number(form.period));
  const classSubjects = useMemo(
    () => subjectsForClass(subjects, context?.gradeLevel, context?.stream),
    [subjects, context?.gradeLevel, context?.stream]
  );
  const selectedSubject = classSubjects.find((subject) => String(subject._id) === String(form.subjectId));
  const sortedTeachers = useMemo(() => {
    const rows = [...(teachers || [])];
    rows.sort((a, b) => {
      const aAssigned = teacherAssignmentFor(assignments, a._id, form.subjectId, context?.gradeLevel, context?.section) ? 1 : 0;
      const bAssigned = teacherAssignmentFor(assignments, b._id, form.subjectId, context?.gradeLevel, context?.section) ? 1 : 0;
      return bAssigned - aAssigned || String(a.name).localeCompare(String(b.name));
    });
    return rows;
  }, [teachers, assignments, form.subjectId, context?.gradeLevel, context?.section]);

  const dirty = JSON.stringify(form) !== initialJson;
  const teacherAssigned = form.teacherId && form.subjectId
    ? teacherAssignmentFor(assignments, form.teacherId, form.subjectId, context?.gradeLevel, context?.section)
    : null;

  const requestClose = () => {
    if (saving) return;
    if (dirty && !window.confirm('Discard your unsaved lesson changes?')) return;
    onClose();
  };

  const checkAvailability = async (next) => {
    if (!next.teacherId && !next.roomId) {
      setAvailability({ teacherConflicts: [], roomConflicts: [], classConflicts: [] });
      return;
    }
    setChecking(true);
    try {
      const response = await api.get('/admin/timetable/availability', {
        params: {
          academicYearId: next.academicYearId || context?.academicYearId || '',
          gradeLevel: next.gradeLevel || context?.gradeLevel,
          section: next.section ?? context?.section,
          day: next.day,
          period: next.period,
          teacherId: next.teacherId || '',
          roomId: next.roomId || '',
          excludeId: next.id || ''
        }
      });
      setAvailability({
        teacherConflicts: response.data.teacherConflicts || [],
        roomConflicts: response.data.roomConflicts || [],
        classConflicts: response.data.classConflicts || []
      });
    } catch {
      setAvailability({ teacherConflicts: [], roomConflicts: [], classConflicts: [] });
    } finally {
      setChecking(false);
    }
  };

  const update = (patch) => {
    const next = { ...form, ...patch };
    setForm(next);
    if (Object.prototype.hasOwnProperty.call(patch, 'teacherId')
      || Object.prototype.hasOwnProperty.call(patch, 'roomId')
      || Object.prototype.hasOwnProperty.call(patch, 'day')
      || Object.prototype.hasOwnProperty.call(patch, 'period')) {
      checkAvailability(next);
    }
  };

  const chooseSubject = (subjectId) => {
    const subject = classSubjects.find((row) => String(row._id) === String(subjectId));
    update({ subjectId, subjectName: subject?.name || '' });
  };

  const chooseRoom = (value) => {
    if (value === '__custom') {
      setRoomMode('custom');
      update({ roomId: '', room: '' });
      return;
    }
    const room = (rooms || []).find((row) => String(row._id) === String(value));
    setRoomMode('catalog');
    update({ roomId: value, room: room?.name || '' });
  };

  const conflictCount = availability.teacherConflicts.length + availability.roomConflicts.length + availability.classConflicts.length;
  const conflictSeverity = availability.teacherConflicts.length || availability.classConflicts.length
    ? 'error'
    : availability.roomConflicts.length ? 'warning' : '';

  const footer = (
    <div className="tt-modal-actions">
      <button type="button" className="btn btn-ghost" onClick={requestClose} disabled={saving}>Cancel</button>
      <div className="tt-modal-actions-right">
        {mode === 'edit' && onDelete && (
          <button type="button" className="btn btn-danger btn-sm" onClick={() => onDelete(entry)} disabled={saving}>
            <Icon name="trash" size={14} /> Delete
          </button>
        )}
        {mode === 'edit' && onDuplicate && (
          <button type="button" className="btn btn-outline btn-sm" onClick={() => onDuplicate(form)} disabled={saving}>
            <Icon name="copy" size={14} /> Duplicate
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onSave(form)}
          disabled={saving || (!form.subjectId && !form.subjectName)}
        >
          {saving ? 'Saving…' : mode === 'edit' ? 'Save changes' : 'Save lesson'}
        </button>
      </div>
    </div>
  );

  return (
    <Modal open={open} onClose={requestClose} title={mode === 'edit' ? 'Edit lesson' : 'Schedule a lesson'} maxWidth={660} footer={footer}>
      <div className="tt-dialog-intro">
        <div className="tt-dialog-class">
          <span className="tt-eyebrow">{context?.academicYearName || 'Current academic year'}</span>
          <strong>{context?.classLabel || `${context?.gradeLevel || ''}${context?.section ? ` / ${context.section}` : ''}`}</strong>
        </div>
        <span className={`tt-status-dot ${form.teacherId && form.subjectId ? 'is-ready' : ''}`}>
          {form.teacherId && form.subjectId ? 'Teacher and subject set' : 'Complete the lesson details'}
        </span>
      </div>

      {error && (
        <div className="tt-inline-alert is-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="tt-form-grid">
        <label className="field">
          <span>Day</span>
          <select value={form.day} onChange={(event) => update({ day: Number(event.target.value) })}>
            {dayOptions.map((day) => <option key={day.name} value={day.number}>{day.name}</option>)}
          </select>
          {fieldErrors.day && <small className="tt-field-error">{fieldErrors.day}</small>}
        </label>
        <label className="field">
          <span>Period</span>
          <select value={form.period} onChange={(event) => update({ period: Number(event.target.value) })}>
            {periods.map((period) => (
              <option key={period.number} value={period.number}>
                {periodLabel(period)} · {formatTimeRange(period.startTime, period.endTime)}
              </option>
            ))}
          </select>
          {fieldErrors.period && <small className="tt-field-error">{fieldErrors.period}</small>}
        </label>
        <div className="field tt-time-preview">
          <span>Lesson time</span>
          <strong>{selectedPeriod ? formatTimeRange(selectedPeriod.startTime, selectedPeriod.endTime) : '—'}</strong>
          <small>{dayName(form.day)} · derived from Timetable setup</small>
        </div>
        <div className="field tt-time-preview">
          <span>Stream / group</span>
          <strong>{form.stream || 'General'}</strong>
          <small>From the selected class</small>
        </div>
      </div>

      <label className="field">
        <span>Subject</span>
        <select value={form.subjectId} onChange={(event) => chooseSubject(event.target.value)}>
          <option value="">Choose a subject…</option>
          {classSubjects.map((subject) => (
            <option key={subject._id} value={subject._id}>
              {subject.name}{subject.isEes ? ' · Decisive' : ''}{subject.stream ? ` · ${subject.stream}` : ''}
            </option>
          ))}
        </select>
        {!classSubjects.length && (
          <small className="tt-field-hint">No subjects are configured for this grade and stream. Add one in Subjects & Curriculum.</small>
        )}
        {fieldErrors.subjectId && <small className="tt-field-error">{fieldErrors.subjectId}</small>}
      </label>

      <label className="field">
        <span>Teacher</span>
        <select value={form.teacherId} onChange={(event) => {
          const teacher = teachers.find((row) => String(row._id) === String(event.target.value));
          update({ teacherId: event.target.value, teacherName: teacher?.name || '' });
        }}>
          <option value="">Unassigned / cover</option>
          {sortedTeachers.map((teacher) => {
            const assigned = teacherAssignmentFor(assignments, teacher._id, form.subjectId, context?.gradeLevel, context?.section);
            return (
              <option key={teacher._id} value={teacher._id}>
                {teacher.name}{assigned ? ' · assigned' : ''}
              </option>
            );
          })}
        </select>
        {selectedSubject && form.teacherId && !teacherAssigned && (
          <small className="tt-field-hint is-warning">
            This teacher is not assigned to {selectedSubject.name} for this class. Saving is allowed as cover.
          </small>
        )}
        {fieldErrors.teacherId && <small className="tt-field-error">{fieldErrors.teacherId}</small>}
      </label>

      <div className="field">
        <span>Room</span>
        {roomMode === 'catalog' && (rooms || []).length > 0 ? (
          <select aria-label="Room" value={form.roomId} onChange={(event) => chooseRoom(event.target.value)}>
            <option value="">No room</option>
            {rooms.map((room) => (
              <option key={room._id} value={room._id}>
                {room.name}{room.code ? ` (${room.code})` : ''} · {room.kind}
              </option>
            ))}
            <option value="__custom">Other / type a room…</option>
          </select>
        ) : (
          <div className="tt-inline-field">
            <input
              aria-label="Room"
              value={form.room}
              maxLength={80}
              placeholder="e.g. Lab 2, Library"
              onChange={(event) => update({ roomId: '', room: event.target.value })}
            />
            {(rooms || []).length > 0 && (
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRoomMode('catalog'); update({ roomId: '', room: '' }); }}>
                Choose from rooms
              </button>
            )}
          </div>
        )}
        {fieldErrors.roomId && <small className="tt-field-error">{fieldErrors.roomId}</small>}
        {fieldErrors.room && <small className="tt-field-error">{fieldErrors.room}</small>}
      </div>

      <label className="field">
        <span>Notes <small>optional</small></span>
        <textarea
          rows={3}
          maxLength={500}
          value={form.notes}
          placeholder="Room change, co-teacher, equipment…"
          onChange={(event) => update({ notes: event.target.value })}
        />
        <small className="tt-field-hint">{form.notes.length}/500</small>
      </label>

      {checking && (
        <div className="tt-checking"><span className="spinner spinner-sm" /> Checking teacher and room availability…</div>
      )}
      {!checking && conflictCount > 0 && (
        <div className={`tt-inline-alert is-${conflictSeverity}`} role="status">
          <Icon name={conflictSeverity === 'error' ? 'alertCircle' : 'alertTriangle'} size={16} />
          <div>
            <strong>{conflictCount} scheduling issue{conflictCount === 1 ? '' : 's'} detected</strong>
            <ul>
              {availability.teacherConflicts.slice(0, 3).map((row) => (
                <li key={`teacher-${row._id}`}>Teacher is already with {row.classLabel || `${row.gradeLevel} / ${row.section}`} in this slot.</li>
              ))}
              {availability.roomConflicts.slice(0, 3).map((row) => (
                <li key={`room-${row._id}`}>Room is already used by {row.classLabel || `${row.gradeLevel} / ${row.section}`} in this slot.</li>
              ))}
              {availability.classConflicts.slice(0, 3).map((row) => (
                <li key={`class-${row._id}`}>This class already has {row.subjectName || 'a lesson'} in this slot.</li>
              ))}
            </ul>
            <small>The server will reject a conflicting save. Move the lesson or choose another teacher or room.</small>
          </div>
        </div>
      )}
    </Modal>
  );
}
