import Icon from '../Icon';
import {
  DAY_NAMES, buildEntryMap, colorFor, dayName, formatTimeRange, highestSeverity, lessonPeriods, periodLabel
} from './timetableUtils';

function severityLabel(issues) {
  if (!issues?.length) return '';
  const severity = highestSeverity(issues);
  return `${severity === 'error' ? 'Schedule error' : severity === 'warning' ? 'Schedule warning' : 'Schedule note'}: ${issues[0].title}`;
}

function LessonCard({ entry, compact, showClass, issues, onClick, readOnly }) {
  const [primary, secondary] = colorFor(entry.subjectName);
  const severity = highestSeverity(issues);
  const content = (
    <>
      <span className="tt-lesson-top">
        <span className="tt-lesson-subject">{entry.subjectName || 'Untitled lesson'}</span>
        {severity && (
          <span className={`tt-issue-dot is-${severity}`} title={severityLabel(issues)} aria-label={severityLabel(issues)} />
        )}
      </span>
      {showClass && entry.classLabel && <span className="tt-lesson-class">{entry.classLabel}</span>}
      <span className="tt-lesson-meta">
        {entry.teacherName && <span><Icon name="user" size={11} />{entry.teacherName}</span>}
        {entry.room && <span><Icon name="building" size={11} />{entry.room}</span>}
      </span>
      {!compact && <span className="tt-lesson-time">{formatTimeRange(entry.startTime, entry.endTime)}</span>}
      {!compact && entry.notes && <span className="tt-lesson-note">{entry.notes}</span>}
    </>
  );
  const style = {
    '--tt-subject': primary,
    '--tt-subject-soft': `${secondary}24`,
    '--tt-subject-border': `${primary}55`
  };
  if (readOnly) {
    return <div className="tt-lesson-card is-readonly" style={style}>{content}</div>;
  }
  return (
    <button
      type="button"
      className="tt-lesson-card"
      style={style}
      onClick={() => onClick?.(entry)}
      aria-label={`${entry.subjectName || 'Lesson'}, ${dayName(entry.day)} period ${entry.period}${entry.teacherName ? `, ${entry.teacherName}` : ''}${severity ? `, ${severityLabel(issues)}` : ''}`}
    >
      {content}
    </button>
  );
}

function BreakRow({ period }) {
  return (
    <>
      <div className="tt-row-label is-break">
        <span>{periodLabel(period)}</span>
        <small>{formatTimeRange(period.startTime, period.endTime)}</small>
      </div>
      <div className={`tt-break-band is-${period.kind || 'break'}`} role="separator" aria-label={`${periodLabel(period)} ${formatTimeRange(period.startTime, period.endTime)}`}>
        <Icon name={period.kind === 'lunch' ? 'utensils' : 'coffee'} size={14} />
        <span>{periodLabel(period)}</span>
        <small>{formatTimeRange(period.startTime, period.endTime)}</small>
      </div>
    </>
  );
}

function WeekGrid({
  config, entries, mode, onCellClick, onEntryClick, issuesByEntryId, readOnly
}) {
  const days = (config?.days || []).map((name) => ({ name, number: DAY_NAMES.indexOf(name) + 1 }));
  const map = buildEntryMap(entries);
  const compact = mode === 'compact';
  const showClass = mode === 'teacher' || mode === 'room';
  const gridStyle = { '--tt-day-count': Math.max(1, days.length) };

  return (
    <div className={`tt-grid${compact ? ' is-compact' : ''}${showClass ? ' is-cross-class' : ''}`} style={gridStyle}>
      <div className="tt-grid-corner">
        <span>{mode === 'teacher' ? 'Teacher' : mode === 'room' ? 'Room' : 'Period'}</span>
      </div>
      {days.map((day) => (
        <div key={day.name} className="tt-day-head" role="columnheader">
          <strong>{compact ? day.name.slice(0, 3) : day.name}</strong>
          {!compact && <small>{entries.filter((entry) => Number(entry.day) === day.number).length} lessons</small>}
        </div>
      ))}

      {(config?.periods || []).map((period) => {
        if (period.kind !== 'lesson') {
          return <BreakRow key={`break-${period.label}-${period.startTime}`} period={period} />;
        }
        return (
          <div className="tt-grid-row" key={`row-${period.number}`}>
            <div className="tt-row-label">
              <strong>{periodLabel(period)}</strong>
              <small>{formatTimeRange(period.startTime, period.endTime)}</small>
            </div>
            {days.map((day) => {
              const entry = map.get(`${day.number}|${Number(period.number)}`);
              const issues = entry ? issuesByEntryId.get(entry._id) : null;
              if (entry) {
                return (
                  <div className="tt-cell has-lesson" key={`${day.number}-${period.number}`}>
                    <LessonCard
                      entry={entry}
                      compact={compact}
                      showClass={showClass}
                      issues={issues}
                      onClick={onEntryClick}
                      readOnly={readOnly}
                    />
                  </div>
                );
              }
              if (readOnly || !onCellClick) {
                return (
                  <div className="tt-cell is-empty is-readonly" key={`${day.number}-${period.number}`}>
                    <span className="tt-empty-mark" aria-hidden="true">—</span>
                  </div>
                );
              }
              return (
                <button
                  type="button"
                  className="tt-cell is-empty"
                  key={`${day.number}-${period.number}`}
                  onClick={() => onCellClick(day.number, Number(period.number))}
                  aria-label={`Add a lesson on ${day.name}, ${periodLabel(period)}`}
                >
                  <span className="tt-add-mark" aria-hidden="true"><Icon name="plus" size={15} /></span>
                  <span className="tt-add-copy">Add lesson</span>
                </button>
              );
            })}
          </div>
        );
      })}
    </div>
  );
}

function DayView({
  config, entries, selectedDay, onCellClick, onEntryClick, issuesByEntryId, readOnly
}) {
  const day = Number(selectedDay) || (config?.days?.length ? DAY_NAMES.indexOf(config.days[0]) + 1 : 1);
  const map = buildEntryMap(entries);
  return (
    <div className="tt-day-view">
      <div className="tt-day-view-head">
        <div>
          <span className="tt-eyebrow">Daily schedule</span>
          <h3>{dayName(day)}</h3>
        </div>
        <span className="tt-day-view-count">
          {entries.filter((entry) => Number(entry.day) === day).length} lessons
        </span>
      </div>
      <div className="tt-day-list">
        {(config?.periods || []).map((period) => {
          if (period.kind !== 'lesson') {
            return (
              <div className={`tt-day-break is-${period.kind || 'break'}`} key={`day-break-${period.label}-${period.startTime}`}>
                <Icon name={period.kind === 'lunch' ? 'utensils' : 'coffee'} size={15} />
                <span>{periodLabel(period)}</span>
                <small>{formatTimeRange(period.startTime, period.endTime)}</small>
              </div>
            );
          }
          const entry = map.get(`${day}|${Number(period.number)}`);
          const issues = entry ? issuesByEntryId.get(entry._id) : null;
          return (
            <div className="tt-day-row" key={`day-${period.number}`}>
              <div className="tt-day-time">
                <strong>{periodLabel(period)}</strong>
                <small>{formatTimeRange(period.startTime, period.endTime)}</small>
              </div>
              {entry ? (
                <LessonCard
                  entry={entry}
                  issues={issues}
                  onClick={onEntryClick}
                  readOnly={readOnly}
                  showClass={false}
                />
              ) : readOnly ? (
                <div className="tt-day-empty is-readonly">No lesson</div>
              ) : (
                <button
                  type="button"
                  className="tt-day-empty"
                  onClick={() => onCellClick?.(day, Number(period.number))}
                >
                  <Icon name="plus" size={15} /> Add a lesson
                </button>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export default function ScheduleGrid({
  config, entries, mode = 'week', selectedDay, onCellClick, onEntryClick, onDayChange, issuesByEntryId, readOnly = false
}) {
  const days = config?.days || [];
  const lessons = lessonPeriods(config);
  if (!days.length || !lessons.length) {
    return (
      <div className="tt-grid-empty">
        <Icon name="settings" size={24} />
        <strong>No school week configured</strong>
        <span>Open Timetable setup to add school days and teaching periods.</span>
      </div>
    );
  }
  if (mode === 'day') {
    return (
      <>
        {onDayChange && (
          <div className="tt-day-switcher" role="tablist" aria-label="Choose a school day">
            {days.map((name) => {
              const number = DAY_NAMES.indexOf(name) + 1;
              return (
                <button
                  type="button"
                  key={name}
                  role="tab"
                  aria-selected={Number(selectedDay) === number}
                  className={Number(selectedDay) === number ? 'is-active' : ''}
                  onClick={() => onDayChange(number)}
                >
                  {name.slice(0, 3)}
                </button>
              );
            })}
          </div>
        )}
        <DayView
          config={config}
          entries={entries}
          selectedDay={selectedDay}
          onCellClick={onCellClick}
          onEntryClick={onEntryClick}
          issuesByEntryId={issuesByEntryId}
          readOnly={readOnly}
        />
      </>
    );
  }
  return (
    <WeekGrid
      config={config}
      entries={entries}
      mode={mode}
      onCellClick={onCellClick}
      onEntryClick={onEntryClick}
      issuesByEntryId={issuesByEntryId}
      readOnly={readOnly}
    />
  );
}
