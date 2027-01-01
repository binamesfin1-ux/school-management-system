import { useMemo, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { DAY_NAMES, lessonPeriods, periodLabel, subjectsForClass } from './timetableUtils';

function slotKey(day, period) {
  return `${Number(day)}|${Number(period)}`;
}

export default function BulkScheduleDialog({
  open, context, config, subjects, teachers, rooms, saving, error, onClose, onSave
}) {
  const days = (config?.days || []).map((name) => ({ name, number: DAY_NAMES.indexOf(name) + 1 }));
  const periods = lessonPeriods(config);
  const classSubjects = useMemo(
    () => subjectsForClass(subjects, context?.gradeLevel, context?.stream),
    [subjects, context?.gradeLevel, context?.stream]
  );
  const [subjectId, setSubjectId] = useState('');
  const [teacherId, setTeacherId] = useState('');
  const [roomId, setRoomId] = useState('');
  const [room, setRoom] = useState('');
  const [notes, setNotes] = useState('');
  const [selectedSlots, setSelectedSlots] = useState([]);

  const selectedSet = useMemo(() => new Set(selectedSlots), [selectedSlots]);
  const selectedCount = selectedSlots.length;
  const slots = selectedSlots.map((key) => {
    const [day, period] = key.split('|').map(Number);
    return { day, period };
  });

  const toggleSlot = (day, period) => {
    const key = slotKey(day, period);
    setSelectedSlots((current) => (
      current.includes(key) ? current.filter((value) => value !== key) : [...current, key]
    ));
  };

  const toggleDay = (day) => {
    const keys = periods.map((period) => slotKey(day, period.number));
    const allSelected = keys.every((key) => selectedSet.has(key));
    setSelectedSlots((current) => (
      allSelected
        ? current.filter((key) => !keys.includes(key))
        : [...new Set([...current, ...keys])]
    ));
  };

  const togglePeriod = (period) => {
    const keys = days.map((day) => slotKey(day.number, period.number));
    const allSelected = keys.every((key) => selectedSet.has(key));
    setSelectedSlots((current) => (
      allSelected
        ? current.filter((key) => !keys.includes(key))
        : [...new Set([...current, ...keys])]
    ));
  };

  const selectAll = () => {
    const keys = days.flatMap((day) => periods.map((period) => slotKey(day.number, period.number)));
    setSelectedSlots(selectedSlots.length === keys.length ? [] : keys);
  };

  const footer = (
    <div className="tt-modal-actions">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
      <button
        type="button"
        className="btn btn-primary"
        disabled={saving || !selectedCount || !subjectId}
        onClick={() => onSave({
          academicYearId: context?.academicYearId,
          gradeLevel: context?.gradeLevel,
          section: context?.section,
          stream: context?.stream,
          subjectId,
          teacherId,
          roomId,
          room,
          notes,
          slots
        })}
      >
        {saving ? 'Scheduling…' : `Schedule ${selectedCount || ''} lesson${selectedCount === 1 ? '' : 's'}`}
      </button>
    </div>
  );

  return (
    <Modal open={open} onClose={onClose} title="Bulk schedule lessons" maxWidth={800} footer={footer}>
      <div className="tt-dialog-intro">
        <div className="tt-dialog-class">
          <span className="tt-eyebrow">Plan several periods at once</span>
          <strong>{context?.classLabel}</strong>
        </div>
        <span className="tt-dialog-note">Every selected slot is validated together. If one slot conflicts, nothing is saved.</span>
      </div>

      {error && (
        <div className="tt-inline-alert is-error" role="alert"><Icon name="alertCircle" size={16} /><span>{error}</span></div>
      )}

      <div className="tt-form-grid">
        <label className="field">
          <span>Subject</span>
          <select value={subjectId} onChange={(event) => setSubjectId(event.target.value)}>
            <option value="">Choose a subject…</option>
            {classSubjects.map((subject) => <option key={subject._id} value={subject._id}>{subject.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Teacher</span>
          <select value={teacherId} onChange={(event) => setTeacherId(event.target.value)}>
            <option value="">Unassigned / cover</option>
            {teachers.map((teacher) => <option key={teacher._id} value={teacher._id}>{teacher.name}</option>)}
          </select>
        </label>
        <label className="field">
          <span>Room</span>
          {rooms.length ? (
            <select value={roomId} onChange={(event) => {
              const value = event.target.value;
              setRoomId(value);
              setRoom(rooms.find((row) => row._id === value)?.name || '');
            }}>
              <option value="">No room</option>
              {rooms.map((row) => <option key={row._id} value={row._id}>{row.name}{row.code ? ` (${row.code})` : ''}</option>)}
            </select>
          ) : (
            <input value={room} maxLength={80} placeholder="Room / location" onChange={(event) => setRoom(event.target.value)} />
          )}
        </label>
      </div>

      <label className="field">
        <span>Notes <small>optional</small></span>
        <input value={notes} maxLength={500} placeholder="Same note for every selected lesson" onChange={(event) => setNotes(event.target.value)} />
      </label>

      <div className="tt-bulk-picker">
        <div className="tt-setup-heading">
          <div>
            <span className="tt-eyebrow">Select slots</span>
            <strong>{selectedCount} lesson{selectedCount === 1 ? '' : 's'} selected</strong>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={selectAll}>
            {selectedCount === days.length * periods.length ? 'Clear all' : 'Select all'}
          </button>
        </div>
        <div className="tt-bulk-table" style={{ '--tt-bulk-days': Math.max(1, days.length) }}>
          <div className="tt-bulk-corner">Period</div>
          {days.map((day) => {
            const keys = periods.map((period) => slotKey(day.number, period.number));
            const allSelected = keys.length > 0 && keys.every((key) => selectedSet.has(key));
            return (
              <button
                type="button"
                key={day.number}
                className={`tt-bulk-day${allSelected ? ' is-active' : ''}`}
                onClick={() => toggleDay(day.number)}
              >
                {day.name.slice(0, 3)}
              </button>
            );
          })}
          {periods.map((period) => {
            const keys = days.map((day) => slotKey(day.number, period.number));
            const allSelected = keys.length > 0 && keys.every((key) => selectedSet.has(key));
            return (
              <div className="tt-bulk-row" key={period.number}>
                <button
                  type="button"
                  className={`tt-bulk-period${allSelected ? ' is-active' : ''}`}
                  onClick={() => togglePeriod(period)}
                >
                  {periodLabel(period)}
                </button>
                {days.map((day) => {
                  const active = selectedSet.has(slotKey(day.number, period.number));
                  return (
                    <button
                      type="button"
                      key={`${day.number}-${period.number}`}
                      className={`tt-bulk-cell${active ? ' is-active' : ''}`}
                      aria-pressed={active}
                      aria-label={`${day.name}, ${periodLabel(period)}`}
                      onClick={() => toggleSlot(day.number, period.number)}
                    >
                      {active ? <Icon name="check" size={14} /> : ''}
                    </button>
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
    </Modal>
  );
}
