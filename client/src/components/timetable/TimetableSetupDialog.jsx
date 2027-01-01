import { useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { DAY_NAMES, formatTimeRange } from './timetableUtils';

function timeToMinutes(value) {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(value || ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

function minutesToTime(value) {
  const clamped = Math.max(0, Math.min((23 * 60) + 59, Number(value) || 0));
  const hours = String(Math.floor(clamped / 60)).padStart(2, '0');
  const minutes = String(clamped % 60).padStart(2, '0');
  return `${hours}:${minutes}`;
}

function nextLessonNumber(periods) {
  const numbers = periods.filter((period) => period.kind === 'lesson').map((period) => Number(period.number) || 0);
  return Math.max(0, ...numbers) + 1;
}

export default function TimetableSetupDialog({
  open, config, context, saving, error, onClose, onSave
}) {
  const [name, setName] = useState(config?.name || 'Standard week');
  const [days, setDays] = useState(config?.days?.length ? [...config.days] : ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday']);
  const [periods, setPeriods] = useState(
    (config?.periods || []).map((period) => ({ ...period }))
  );
  const [roomRequired, setRoomRequired] = useState(!!config?.roomRequired);

  const toggleDay = (day) => {
    setDays((current) => (
      current.includes(day) ? current.filter((value) => value !== day) : [...current, day]
    ));
  };

  const updatePeriod = (index, patch) => {
    setPeriods((current) => current.map((period, rowIndex) => (
      rowIndex === index ? { ...period, ...patch } : period
    )));
  };

  const addLesson = () => {
    setPeriods((current) => {
      const end = current.map((period) => timeToMinutes(period.endTime)).filter((value) => value != null);
      const start = end.length ? Math.max(...end) : 8 * 60;
      return [...current, {
        number: nextLessonNumber(current),
        label: `Period ${nextLessonNumber(current)}`,
        startTime: minutesToTime(start),
        endTime: minutesToTime(start + 45),
        kind: 'lesson'
      }];
    });
  };

  const addBreak = (kind) => {
    setPeriods((current) => {
      const end = current.map((period) => timeToMinutes(period.endTime)).filter((value) => value != null);
      const start = end.length ? Math.max(...end) : 10 * 60;
      return [...current, {
        number: null,
        label: kind === 'lunch' ? 'Lunch' : 'Break',
        startTime: minutesToTime(start),
        endTime: minutesToTime(start + (kind === 'lunch' ? 40 : 20)),
        kind
      }];
    });
  };

  const removePeriod = (index) => {
    setPeriods((current) => current.filter((_, rowIndex) => rowIndex !== index));
  };

  const movePeriod = (index, direction) => {
    setPeriods((current) => {
      const target = index + direction;
      if (target < 0 || target >= current.length) return current;
      const next = [...current];
      const [row] = next.splice(index, 1);
      next.splice(target, 0, row);
      return next;
    });
  };

  const footer = (
    <div className="tt-modal-actions">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
      <button
        type="button"
        className="btn btn-primary"
        onClick={() => onSave({ name, days, periods, roomRequired, academicYearId: context?.academicYearId })}
        disabled={saving}
      >
        {saving ? 'Saving setup…' : 'Save timetable setup'}
      </button>
    </div>
  );

  return (
    <Modal open={open} onClose={onClose} title="Timetable setup" maxWidth={940} footer={footer}>
      <div className="tt-dialog-intro">
        <div className="tt-dialog-class">
          <span className="tt-eyebrow">School week</span>
          <strong>{context?.academicYearName || 'Current academic year'}</strong>
        </div>
        <span className="tt-dialog-note">Changes preserve existing lessons and report any lesson left outside the new periods.</span>
      </div>

      {error && (
        <div className="tt-inline-alert is-error" role="alert">
          <Icon name="alertCircle" size={16} />
          <span>{error}</span>
        </div>
      )}

      <div className="tt-setup-top">
        <label className="field">
          <span>Configuration name</span>
          <input value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </label>
        <label className="tt-check-row">
          <input type="checkbox" checked={roomRequired} onChange={(event) => setRoomRequired(event.target.checked)} />
          <span>
            <strong>Require a room for every lesson</strong>
            <small>Publishing will flag lessons without a classroom.</small>
          </span>
        </label>
      </div>

      <div className="tt-setup-section">
        <div className="tt-setup-heading">
          <div>
            <span className="tt-eyebrow">School days</span>
            <strong>{days.length} day{days.length === 1 ? '' : 's'} each week</strong>
          </div>
        </div>
        <div className="tt-day-picker">
          {DAY_NAMES.map((day) => (
            <label key={day} className={`tt-day-check${days.includes(day) ? ' is-checked' : ''}`}>
              <input type="checkbox" checked={days.includes(day)} onChange={() => toggleDay(day)} />
              <span>{day}</span>
            </label>
          ))}
        </div>
      </div>

      <div className="tt-setup-section">
        <div className="tt-setup-heading">
          <div>
            <span className="tt-eyebrow">Periods and breaks</span>
            <strong>{periods.filter((period) => period.kind === 'lesson').length} teaching periods</strong>
          </div>
          <div className="tt-setup-add">
            <button type="button" className="btn btn-outline btn-sm" onClick={addLesson}><Icon name="plus" size={14} /> Period</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => addBreak('break')}><Icon name="coffee" size={14} /> Break</button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => addBreak('lunch')}><Icon name="utensils" size={14} /> Lunch</button>
          </div>
        </div>

        <div className="tt-period-table">
          <div className="tt-period-head">
            <span>Type</span><span>Number</span><span>Label</span><span>Starts</span><span>Ends</span><span />
          </div>
          {periods.map((period, index) => (
            <div className={`tt-period-row is-${period.kind}`} key={`${period.kind}-${period.number}-${index}`}>
              <select value={period.kind} onChange={(event) => {
                const kind = event.target.value;
                updatePeriod(index, {
                  kind,
                  number: kind === 'lesson' ? (period.number || nextLessonNumber(periods)) : null,
                  label: period.label || (kind === 'lunch' ? 'Lunch' : kind === 'break' ? 'Break' : `Period ${period.number || nextLessonNumber(periods)}`)
                });
              }}>
                <option value="lesson">Lesson</option>
                <option value="break">Break</option>
                <option value="lunch">Lunch</option>
              </select>
              {period.kind === 'lesson' ? (
                <input
                  type="number"
                  min="1"
                  max="30"
                  value={period.number ?? ''}
                  onChange={(event) => updatePeriod(index, { number: Number(event.target.value) })}
                />
              ) : <span className="tt-period-dash">—</span>}
              <input value={period.label || ''} maxLength={60} onChange={(event) => updatePeriod(index, { label: event.target.value })} />
              <input type="time" value={period.startTime || ''} onChange={(event) => updatePeriod(index, { startTime: event.target.value })} />
              <input type="time" value={period.endTime || ''} onChange={(event) => updatePeriod(index, { endTime: event.target.value })} />
              <div className="tt-period-actions">
                <button type="button" className="tt-icon-btn" onClick={() => movePeriod(index, -1)} disabled={index === 0} aria-label="Move period up">
                  <Icon name="chevronDown" size={13} className="is-flip" />
                </button>
                <button type="button" className="tt-icon-btn" onClick={() => movePeriod(index, 1)} disabled={index === periods.length - 1} aria-label="Move period down">
                  <Icon name="chevronDown" size={13} />
                </button>
                <button type="button" className="tt-icon-btn is-danger" onClick={() => removePeriod(index)} aria-label="Remove period">
                  <Icon name="trash" size={13} />
                </button>
              </div>
              <small className="tt-period-time">{formatTimeRange(period.startTime, period.endTime)}</small>
            </div>
          ))}
        </div>
        <p className="tt-setup-hint">
          Periods must run in chronological order and may not overlap. Existing lessons are never deleted by a setup change.
        </p>
      </div>
    </Modal>
  );
}
