import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import RowMenu from '../../components/ui/RowMenu';
import { useAuth } from '../../context/AuthContext';
import { P, can } from '../../auth/permissions';
import './eventsPremium.css';

// ---------------------------------------------------------------------------
// Static labels and date helpers
// ---------------------------------------------------------------------------

const PAGE_SIZE = 20;

const EMPTY_FILTERS = Object.freeze({
  q: '', category: '', status: '', state: '', audience: '', grade: '', section: '',
  stream: '', organizerId: '', locationType: '', from: '', to: '', attention: ''
});

const STATUS_LABELS = { draft: 'Draft', published: 'Published', cancelled: 'Cancelled' };
const STATE_LABELS = { upcoming: 'Upcoming', ongoing: 'Ongoing', completed: 'Completed' };

const LOCATION_LABELS = {
  campus: 'School campus',
  classroom: 'Classroom',
  auditorium: 'Auditorium',
  sports_field: 'Sports field',
  online: 'Online event',
  external: 'External venue',
  custom: 'Custom location'
};

const AUDIT_LABELS = {
  'event.created': 'Event created',
  'event.updated': 'Event updated',
  'event.published': 'Event published',
  'event.unpublished': 'Event returned to draft',
  'event.cancelled': 'Event cancelled',
  'event.duplicated': 'Event duplicated',
  'event.deleted': 'Draft deleted'
};

const MONTH_NAMES = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const DOW = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

function pad(n) {
  return String(n).padStart(2, '0');
}

function ymd(d) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function parseDay(value) {
  const [y, m, d] = String(value || '').split('-').map(Number);
  if (!y || !m || !d) return null;
  return new Date(y, m - 1, d);
}

function addDays(d, n) {
  const next = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  next.setDate(next.getDate() + n);
  return next;
}

function startOfDay(d) {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate());
}

function startOfWeek(d) {
  const day = startOfDay(d);
  const offset = (day.getDay() + 6) % 7;
  return addDays(day, -offset);
}

function startOfMonth(d) {
  return new Date(d.getFullYear(), d.getMonth(), 1);
}

function calendarRange(view, cursor) {
  if (view === 'month') {
    const start = startOfWeek(startOfMonth(cursor));
    return { from: start, to: addDays(start, 41) };
  }
  if (view === 'week') {
    const start = startOfWeek(cursor);
    return { from: start, to: addDays(start, 6) };
  }
  return { from: startOfDay(cursor), to: startOfDay(cursor) };
}

function calendarTitle(view, cursor) {
  if (view === 'month') return `${MONTH_NAMES[cursor.getMonth()]} ${cursor.getFullYear()}`;
  if (view === 'week') {
    const start = startOfWeek(cursor);
    const end = addDays(start, 6);
    const sameMonth = start.getMonth() === end.getMonth();
    return `${start.getDate()}${sameMonth ? '' : ` ${MONTH_NAMES[start.getMonth()].slice(0, 3)}`} – ${end.getDate()} ${MONTH_NAMES[end.getMonth()].slice(0, 3)} ${end.getFullYear()}`;
  }
  return cursor.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

function fmtDate(value, withWeekday = true) {
  const d = parseDay(value);
  if (!d) return '—';
  return d.toLocaleDateString(undefined, {
    ...(withWeekday ? { weekday: 'short' } : {}),
    day: 'numeric', month: 'short', year: 'numeric'
  });
}

function fmtTime(value) {
  if (!value) return '';
  const [h, m] = String(value).split(':').map(Number);
  if (!Number.isFinite(h)) return value;
  const suffix = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 || 12;
  return `${hour}:${pad(m || 0)} ${suffix}`;
}

function dateRange(event) {
  if (!event || !event.date) return '—';
  const start = fmtDate(event.date);
  const multi = event.endDate && event.endDate !== event.date;
  const end = multi ? fmtDate(event.endDate) : '';
  if (event.allDay) return multi ? `${start} – ${end}` : `${start} · All day`;
  const startTime = fmtTime(event.time);
  const endTime = !multi ? fmtTime(event.endTime) : '';
  if (multi) return `${start}, ${startTime} – ${end}${event.endTime ? `, ${fmtTime(event.endTime)}` : ''}`;
  return `${start}${startTime ? ` · ${startTime}${endTime ? `–${endTime}` : ''}` : ''}`;
}

function formatDateTime(value) {
  if (!value) return '';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleString(undefined, {
    day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit'
  });
}

function countdownText(event) {
  if (!event || event.status !== 'published') return '';
  if (event.state === 'ongoing') return 'Happening now';
  if (event.state === 'completed') return 'Event ended';
  const start = parseDay(event.date);
  if (!start) return '';
  if (!event.allDay && event.time) {
    const [h, m] = event.time.split(':').map(Number);
    start.setHours(h || 0, m || 0, 0, 0);
  }
  const diff = start.getTime() - Date.now();
  if (diff <= 0) return event.isToday ? 'Today' : 'Starting soon';
  const hours = Math.round(diff / 3600000);
  if (hours < 24) return hours <= 1 ? 'Starts in less than an hour' : `Starts in ${hours} hours`;
  const days = Math.ceil(diff / 86400000);
  return days === 1 ? 'Starts tomorrow' : `Starts in ${days} days`;
}

function audienceText(audience, staffRoles) {
  if (!audience) return 'No audience selected';
  const roles = audience.roles || [];
  const classBits = [];
  if ((audience.grades || []).length) classBits.push(`Grade ${audience.grades.join(', ')}`);
  if ((audience.sections || []).length) classBits.push(`Section ${audience.sections.join(', ')}`);
  if ((audience.streams || []).length) classBits.push(`Stream ${audience.streams.join(', ')}`);
  const suffix = classBits.length ? ` (${classBits.join(' · ')})` : '';
  const parts = [];
  if (roles.includes('students')) parts.push(`Students${suffix}`);
  if (roles.includes('parents')) parts.push(`Parents${suffix}`);
  if (roles.includes('staff')) {
    const selected = audience.staffRoles || [];
    const labels = selected.map((key) => (staffRoles || []).find((r) => r.key === key)?.label || key);
    parts.push(labels.length ? `Staff: ${labels.join(', ')}` : 'All staff');
  }
  return parts.join(' · ') || 'No audience selected';
}

function errorMessage(err, fallback) {
  return (err && err.response && err.response.data && err.response.data.error)
    || (err && err.message)
    || fallback;
}

function eventOnDay(event, day) {
  return event.date <= day && (event.endDate || event.date) >= day;
}

function sortDayEvents(list) {
  return [...list].sort((a, b) => {
    if (a.allDay !== b.allDay) return a.allDay ? -1 : 1;
    return String(a.time || '').localeCompare(String(b.time || ''));
  });
}

function statusLabel(event) {
  return STATUS_LABELS[event.status] || event.status;
}

function statusTone(event) {
  if (event.status === 'cancelled') return 'red';
  if (event.status === 'draft') return 'amber';
  return 'green';
}

function stateTone(state) {
  if (state === 'ongoing') return 'teal';
  if (state === 'completed') return 'slate';
  return 'blue';
}

function toggleValue(list, value) {
  return list.includes(value) ? list.filter((v) => v !== value) : [...list, value];
}

// ---------------------------------------------------------------------------
// Small visual primitives
// ---------------------------------------------------------------------------

function Badge({ tone = 'slate', children }) {
  return <span className={`ev-badge ev-badge-${tone}`}><span className="ev-badge-dot" aria-hidden="true" />{children}</span>;
}

function StatCard({ icon, label, value, hint, tone, active, onClick }) {
  return (
    <button
      type="button"
      className={`ev-stat${active ? ' is-active' : ''}`}
      onClick={onClick}
      aria-pressed={active}
      title={hint}
    >
      <span className={`ev-stat-icon ev-tone-${tone}`}><Icon name={icon} size={18} /></span>
      <span className="ev-stat-copy">
        <span className="ev-stat-label">{label}</span>
        <span className="ev-stat-value">{value == null ? '—' : value}</span>
        <span className="ev-stat-hint">{hint}</span>
      </span>
    </button>
  );
}

function EmptyState({ icon, title, text, action, secondary }) {
  return (
    <div className="ev-state ev-state-empty">
      <div className="ev-state-icon"><Icon name={icon} size={30} /></div>
      <h3>{title}</h3>
      <p>{text}</p>
      <div className="ev-state-actions">{action}{secondary}</div>
    </div>
  );
}

function LoadingSkeleton() {
  return (
    <div className="ev-skeleton" aria-busy="true" aria-label="Loading events">
      <div className="ev-skeleton-row ev-skeleton-head" />
      {[0, 1, 2, 3, 4, 5].map((n) => (
        <div className="ev-skeleton-row" key={n}>
          <span className="ev-skel ev-skel-title" />
          <span className="ev-skel ev-skel-mid" />
          <span className="ev-skel ev-skel-short" />
          <span className="ev-skel ev-skel-mid" />
        </div>
      ))}
    </div>
  );
}

function ProgressBar({ value, max }) {
  const pct = max > 0 ? Math.min(100, Math.round((value / max) * 100)) : 0;
  return (
    <div className="ev-progress-track" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max || 0}>
      <span className="ev-progress-fill" style={{ width: `${pct}%` }} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Calendar views
// ---------------------------------------------------------------------------

function MonthCalendar({ events, cursor, onShift, onToday, onDay, onOpen }) {
  const days = useMemo(() => {
    const start = startOfWeek(startOfMonth(cursor));
    return Array.from({ length: 42 }, (_, i) => addDays(start, i));
  }, [cursor]);
  const today = ymd(new Date());

  return (
    <div className="ev-cal">
      <div className="ev-cal-head">
        <div>
          <h2 className="ev-cal-title">{calendarTitle('month', cursor)}</h2>
          <p className="ev-cal-sub">Month view · multi-day events appear on every date they cover</p>
        </div>
        <div className="ev-cal-nav">
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(-1)} aria-label="Previous month"><Icon name="chevronLeft" size={15} /></button>
          <button type="button" className="btn btn-sm btn-outline" onClick={onToday}>Today</button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(1)} aria-label="Next month"><Icon name="chevronRight" size={15} /></button>
        </div>
      </div>
      <div className="ev-cal-scroll">
        <div className="ev-month" role="grid" aria-label={`${calendarTitle('month', cursor)} events`}>
          <div className="ev-month-weekdays" role="row">
            {DOW.map((d) => <div key={d} role="columnheader" className="ev-month-weekday">{d}</div>)}
          </div>
          <div className="ev-month-grid">
            {days.map((day) => {
              const dayKey = ymd(day);
              const inMonth = day.getMonth() === cursor.getMonth();
              const isToday = dayKey === today;
              const list = sortDayEvents(events.filter((e) => eventOnDay(e, dayKey)));
              return (
                <div
                  key={dayKey}
                  role="gridcell"
                  className={`ev-month-day${inMonth ? '' : ' is-outside'}${isToday ? ' is-today' : ''}`}
                  aria-label={`${day.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' })}${list.length ? `, ${list.length} events` : ', no events'}`}
                >
                  <button type="button" className="ev-month-daynum" onClick={() => onDay(day)}>
                    {day.getDate()}
                  </button>
                  <div className="ev-month-events">
                    {list.slice(0, 3).map((event) => (
                      <button
                        type="button"
                        key={event._id}
                        className={`ev-cal-chip ev-tone-${event.categoryTone || 'slate'}${event.status === 'cancelled' ? ' is-cancelled' : ''}${event.date < dayKey ? ' is-continued' : ''}${(event.endDate || event.date) > dayKey ? ' is-continuing' : ''}`}
                        onClick={() => onOpen(event)}
                        title={`${event.title} · ${dateRange(event)}`}
                      >
                        <span className="ev-cal-chip-dot" aria-hidden="true" />
                        <span className="ev-cal-chip-time">{event.allDay ? 'All day' : fmtTime(event.time)}</span>
                        <span className="ev-cal-chip-title">{event.title}</span>
                      </button>
                    ))}
                    {list.length > 3 && (
                      <button type="button" className="ev-cal-more" onClick={() => onDay(day)}>
                        +{list.length - 3} more
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function WeekCalendar({ events, cursor, onShift, onToday, onDay, onOpen }) {
  const start = startOfWeek(cursor);
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  const today = ymd(new Date());

  return (
    <div className="ev-cal">
      <div className="ev-cal-head">
        <div>
          <h2 className="ev-cal-title">{calendarTitle('week', cursor)}</h2>
          <p className="ev-cal-sub">Week view · click a day to see every event</p>
        </div>
        <div className="ev-cal-nav">
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(-1)} aria-label="Previous week"><Icon name="chevronLeft" size={15} /></button>
          <button type="button" className="btn btn-sm btn-outline" onClick={onToday}>Today</button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(1)} aria-label="Next week"><Icon name="chevronRight" size={15} /></button>
        </div>
      </div>
      <div className="ev-cal-scroll">
        <div className="ev-week">
          {days.map((day) => {
            const dayKey = ymd(day);
            const list = sortDayEvents(events.filter((e) => eventOnDay(e, dayKey)));
            const isToday = dayKey === today;
            return (
              <div className={`ev-week-col${isToday ? ' is-today' : ''}`} key={dayKey}>
                <button type="button" className="ev-week-dayhead" onClick={() => onDay(day)}>
                  <span className="ev-week-dow">{DOW[(day.getDay() + 6) % 7]}</span>
                  <span className="ev-week-date">{day.getDate()}</span>
                  <span className="ev-week-month">{MONTH_NAMES[day.getMonth()].slice(0, 3)}</span>
                </button>
                <div className="ev-week-events">
                  {list.length === 0 && <span className="ev-week-empty">No events</span>}
                  {list.map((event) => (
                    <button
                      type="button"
                      key={event._id}
                      className={`ev-week-event ev-tone-${event.categoryTone || 'slate'}${event.status === 'cancelled' ? ' is-cancelled' : ''}`}
                      onClick={() => onOpen(event)}
                    >
                      <span className="ev-week-event-time">
                        {event.allDay ? 'All day' : fmtTime(event.time)}
                        {event.endDate && event.endDate !== event.date ? ' · multi-day' : ''}
                      </span>
                      <span className="ev-week-event-title">{event.title}</span>
                      {event.location && <span className="ev-week-event-meta"><Icon name="pin" size={11} /> {event.location}</span>}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

function DayCalendar({ events, cursor, onShift, onToday, onOpen }) {
  const dayKey = ymd(cursor);
  const list = sortDayEvents(events.filter((e) => eventOnDay(e, dayKey)));
  return (
    <div className="ev-cal">
      <div className="ev-cal-head">
        <div>
          <h2 className="ev-cal-title">{calendarTitle('day', cursor)}</h2>
          <p className="ev-cal-sub">{list.length === 0 ? 'No events scheduled' : `${list.length} event${list.length === 1 ? '' : 's'} · including events that span this day`}</p>
        </div>
        <div className="ev-cal-nav">
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(-1)} aria-label="Previous day"><Icon name="chevronLeft" size={15} /></button>
          <button type="button" className="btn btn-sm btn-outline" onClick={onToday}>Today</button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => onShift(1)} aria-label="Next day"><Icon name="chevronRight" size={15} /></button>
        </div>
      </div>
      {list.length === 0 ? (
        <div className="ev-day-empty">
          <div className="ev-state-icon"><Icon name="calendar" size={26} /></div>
          <h3>Nothing on this day</h3>
          <p>Choose another date, or create an event for this day.</p>
        </div>
      ) : (
        <div className="ev-day-list">
          {list.map((event) => (
            <button type="button" key={event._id} className="ev-day-item" onClick={() => onOpen(event)}>
              <span className="ev-day-time">
                <strong>{event.allDay ? 'All day' : fmtTime(event.time) || 'Any time'}</strong>
                {!event.allDay && event.endTime && <small>to {fmtTime(event.endTime)}</small>}
                {event.endDate && event.endDate !== event.date && <small>{fmtDate(event.endDate, false)}</small>}
              </span>
              <span className={`ev-day-bar ev-tone-${event.categoryTone || 'slate'}`} aria-hidden="true" />
              <span className="ev-day-copy">
                <span className="ev-day-title">{event.title}</span>
                <span className="ev-day-meta">
                  <Badge tone={statusTone(event)}>{statusLabel(event)}</Badge>
                  {event.status === 'published' && <Badge tone={stateTone(event.state)}>{STATE_LABELS[event.state] || event.state}</Badge>}
                  <span className={`ev-cat ev-tone-${event.categoryTone || 'slate'}`}>{event.categoryLabel}</span>
                </span>
                <span className="ev-day-sub">
                  {event.location || 'No location'} · {event.audienceLabel}
                </span>
              </span>
              <Icon name="chevronRight" size={16} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Detail drawer
// ---------------------------------------------------------------------------

function ParticipantsPanel({ state, onRetry }) {
  if (!state || state.loading) {
    return <div className="ev-panel-loading"><span className="spinner" /> Loading participants…</div>;
  }
  if (state.error) {
    return (
      <div className="ev-inline-error" role="alert">
        <Icon name="alertTriangle" size={16} /> {state.error}
        <button type="button" className="btn btn-sm btn-outline" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  return (
    <div className="ev-participants">
      <div className="ev-participants-head">
        <span>{state.registered} registered</span>
        <span>{state.capacity > 0 ? `${state.capacity} seats` : 'Unlimited seats'}</span>
      </div>
      {state.capacity > 0 && <ProgressBar value={state.registered} max={state.capacity} />}
      {state.items.length === 0 ? (
        <p className="ev-muted">No registrations yet.</p>
      ) : (
        <div className="ev-table-wrap">
          <table className="ev-mini-table">
            <thead><tr><th>Name</th><th>Type</th><th>Registered</th></tr></thead>
            <tbody>
              {state.items.map((p) => (
                <tr key={p._id}>
                  <td>{p.userName || p.userId}</td>
                  <td>{p.userType === 'parent' ? 'Parent' : 'Student'}</td>
                  <td>{formatDateTime(p.registeredAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function ActivityPanel({ state, onRetry }) {
  if (!state || state.loading) {
    return <div className="ev-panel-loading"><span className="spinner" /> Loading activity…</div>;
  }
  if (state.error) {
    return (
      <div className="ev-inline-error" role="alert">
        <Icon name="alertTriangle" size={16} /> {state.error}
        <button type="button" className="btn btn-sm btn-outline" onClick={onRetry}>Try again</button>
      </div>
    );
  }
  if (!state.items.length) return <p className="ev-muted">No recorded activity for this event yet.</p>;
  return (
    <ol className="ev-activity">
      {state.items.map((row) => (
        <li key={row._id}>
          <span className="ev-activity-dot" aria-hidden="true" />
          <div>
            <strong>{AUDIT_LABELS[row.action] || row.action}</strong>
            <span className="ev-activity-meta">
              {row.details?.actorName || row.actorId || 'System'} · {row.actorType} · {formatDateTime(row.createdAt)}
            </span>
            {row.details && row.details.reason && <p className="ev-activity-note">Reason: {row.details.reason}</p>}
            {row.details && row.details.fields && row.details.fields.length > 0 && (
              <p className="ev-activity-note">Changed: {row.details.fields.join(', ')}</p>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

// ---------------------------------------------------------------------------
// Editor
// ---------------------------------------------------------------------------

function blankForm(session) {
  const today = ymd(new Date());
  return {
    title: '',
    summary: '',
    description: '',
    category: 'academic',
    coverImage: '',
    date: today,
    time: '09:00',
    endDate: today,
    endTime: '10:00',
    allDay: false,
    locationType: 'campus',
    location: '',
    roomId: '',
    onlineUrl: '',
    audience: { roles: ['students', 'parents', 'staff'], grades: [], sections: [], streams: [], staffRoles: [] },
    organizerId: session && session.admin_id ? String(session.admin_id) : '',
    organizerName: (session && (session.full_name || session.username)) || '',
    contactPerson: '',
    contactEmail: '',
    contactPhone: '',
    registrationEnabled: false,
    capacity: 0,
    registrationDeadline: '',
    preparationInstructions: '',
    participationNotes: '',
    internalNotes: ''
  };
}

function formFromEvent(event) {
  return {
    title: event.title || '',
    summary: event.summary || '',
    description: event.description || '',
    category: event.category || 'academic',
    coverImage: event.coverImage || '',
    date: event.date || '',
    time: event.time || '',
    endDate: event.endDate || event.date || '',
    endTime: event.endTime || '',
    allDay: !!event.allDay,
    locationType: event.locationType || 'campus',
    location: event.location || '',
    roomId: event.roomId || '',
    onlineUrl: event.onlineUrl || '',
    audience: {
      roles: (event.audience && event.audience.roles) || ['students', 'parents', 'staff'],
      grades: (event.audience && event.audience.grades) || [],
      sections: (event.audience && event.audience.sections) || [],
      streams: (event.audience && event.audience.streams) || [],
      staffRoles: (event.audience && event.audience.staffRoles) || []
    },
    organizerId: event.organizerId || '',
    organizerName: event.organizerName || '',
    contactPerson: event.contactPerson || '',
    contactEmail: event.contactEmail || '',
    contactPhone: event.contactPhone || '',
    registrationEnabled: !!event.registrationEnabled,
    capacity: event.capacity || 0,
    registrationDeadline: event.registrationDeadline || '',
    preparationInstructions: event.preparationInstructions || '',
    participationNotes: event.participationNotes || '',
    internalNotes: event.internalNotes || ''
  };
}

function validateForm(form) {
  const errors = {};
  if (!form.title.trim()) errors.title = 'Give the event a title.';
  if (!form.date) errors.date = 'Choose a start date.';
  if (!form.endDate) errors.endDate = 'Choose an end date.';
  if (form.date && form.endDate && form.endDate < form.date) errors.endDate = 'The end date cannot be before the start date.';
  if (!form.allDay) {
    if (!/^\d{2}:\d{2}$/.test(form.time)) errors.time = 'Choose a valid start time.';
    if (form.endTime && form.endDate === form.date && form.endTime < form.time) {
      errors.endTime = 'The end time must be after the start time.';
    }
  }
  if (form.locationType === 'online') {
    if (!/^https?:\/\/\S+/i.test(form.onlineUrl)) errors.onlineUrl = 'Add a meeting link starting with http:// or https://.';
  } else if (form.locationType === 'classroom') {
    if (!form.roomId && !form.location.trim()) errors.location = 'Choose a classroom or enter a room name.';
  } else if (!form.location.trim()) {
    errors.location = 'Add the event location.';
  }
  if (!form.audience.roles.length) errors.audience = 'Choose at least one audience.';
  if (form.registrationEnabled && form.registrationDeadline && form.registrationDeadline > form.date) {
    errors.registrationDeadline = 'Registration must close on or before the event date.';
  }
  if (form.contactEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.contactEmail)) {
    errors.contactEmail = 'Enter a valid contact email.';
  }
  return errors;
}

function EventEditor({
  editor, meta, onChange, onCover, coverUploading
}) {
  const form = editor.form;
  const errors = editor.errors || {};
  const ids = useId();
  const id = (suffix) => `${ids}-${suffix}`;
  const update = (patch) => onChange(patch);
  const updateAudience = (patch) => {
    const audience = { ...form.audience, ...patch };
    const registerable = audience.roles.includes('students') || audience.roles.includes('parents');
    update(registerable
      ? { audience }
      : { audience, registrationEnabled: false, capacity: 0, registrationDeadline: '' });
  };
  const gradeMeta = form.audience.grades.length === 1
    ? (meta?.classes || []).find((c) => String(c.grade) === String(form.audience.grades[0]))
    : null;
  const sectionOptions = gradeMeta ? gradeMeta.sections : (meta?.sections || []);
  const streamOptions = gradeMeta ? gradeMeta.streams : (meta?.streams || []);
  const canRegister = form.audience.roles.includes('students') || form.audience.roles.includes('parents');
  const selectedRoom = (meta?.classrooms || []).find((r) => String(r.id) === String(form.roomId));
  const audienceSummary = (() => {
    const parts = [];
    const classBits = [];
    if (form.audience.grades.length) classBits.push(`Grade ${form.audience.grades.join(', ')}`);
    if (form.audience.sections.length) classBits.push(`Section ${form.audience.sections.join(', ')}`);
    if (form.audience.streams.length) classBits.push(`Stream ${form.audience.streams.join(', ')}`);
    const suffix = classBits.length ? ` (${classBits.join(' · ')})` : '';
    if (form.audience.roles.includes('students')) parts.push(`Students${suffix}`);
    if (form.audience.roles.includes('parents')) parts.push(`Parents${suffix}`);
    if (form.audience.roles.includes('staff')) parts.push(form.audience.staffRoles.length ? 'Selected staff roles' : 'All staff');
    return parts.join(' · ') || 'No audience selected';
  })();

  return (
    <div className="ev-editor">
      {Object.keys(errors).length > 0 && (
        <div className="ev-form-error" role="alert">
          <Icon name="alertTriangle" size={17} />
          <div>
            <strong>Please check the highlighted fields.</strong>
            <ul>{Object.values(errors).slice(0, 4).map((msg) => <li key={msg}>{msg}</li>)}</ul>
          </div>
        </div>
      )}
      {editor.serverError && (
        <div className="ev-form-error" role="alert"><Icon name="alertTriangle" size={17} /><span>{editor.serverError}</span></div>
      )}

      <fieldset className="ev-fieldset">
        <legend>Basic information</legend>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('title')}>Event title <span className="ev-req">*</span></label>
          <input
            id={id('title')}
            value={form.title}
            maxLength={160}
            onChange={(e) => update({ title: e.target.value })}
            placeholder="e.g. Grade 11 Science Fair"
            aria-invalid={!!errors.title}
            autoFocus
          />
          {errors.title && <span className="ev-field-error">{errors.title}</span>}
        </div>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('summary')}>Short summary</label>
          <input
            id={id('summary')}
            value={form.summary}
            maxLength={300}
            onChange={(e) => update({ summary: e.target.value })}
            placeholder="One line students will see in the calendar"
          />
          <span className="ev-help">{form.summary.length}/300</span>
        </div>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('description')}>Detailed description</label>
          <textarea
            id={id('description')}
            rows={5}
            value={form.description}
            onChange={(e) => update({ description: e.target.value })}
            placeholder="What is happening, who is involved, and what should people bring?"
          />
        </div>
        <div className="ev-field">
          <label htmlFor={id('category')}>Category</label>
          <select id={id('category')} value={form.category} onChange={(e) => update({ category: e.target.value })}>
            {(meta?.categories || [{ key: 'general', label: 'General' }]).map((c) => (
              <option key={c.key} value={c.key}>{c.label}</option>
            ))}
          </select>
        </div>
        <div className="ev-field ev-cover-field">
          <span className="ev-label">Cover image</span>
          <div className="ev-cover-picker">
            {form.coverImage ? (
              <div className="ev-cover-preview">
                <img src={assetUrl(form.coverImage)} alt="Event cover preview" />
                <div className="ev-cover-actions">
                  <label className="btn btn-sm btn-outline">
                    Replace
                    <input
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) onCover(f); e.target.value = ''; }}
                      hidden
                    />
                  </label>
                  <button type="button" className="btn btn-sm btn-outline" onClick={() => update({ coverImage: '' })}>Remove</button>
                </div>
              </div>
            ) : (
              <label className="ev-cover-drop">
                <Icon name={coverUploading ? 'refresh' : 'camera'} size={20} />
                <span>{coverUploading ? 'Uploading…' : 'Add a cover image'}</span>
                <small>JPG, PNG or WebP · up to 3 MB</small>
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={coverUploading}
                  onChange={(e) => { const f = e.target.files && e.target.files[0]; if (f) onCover(f); e.target.value = ''; }}
                  hidden
                />
              </label>
            )}
          </div>
        </div>
      </fieldset>

      <fieldset className="ev-fieldset">
        <legend>Date and time</legend>
        <div className="ev-switch-row">
          <label className="ev-switch">
            <input
              type="checkbox"
              checked={form.allDay}
              onChange={(e) => update({ allDay: e.target.checked })}
            />
            <span className="ev-switch-track" aria-hidden="true" />
            <span>All-day event</span>
          </label>
          <p className="ev-help">Multi-day events stay visible on every date they cover.</p>
        </div>
        <div className="ev-grid-2">
          <div className="ev-field">
            <label htmlFor={id('date')}>Start date <span className="ev-req">*</span></label>
            <input
              id={id('date')}
              type="date"
              value={form.date}
              onChange={(e) => {
                const date = e.target.value;
                update({ date, endDate: !form.endDate || form.endDate < date ? date : form.endDate });
              }}
              aria-invalid={!!errors.date}
            />
            {errors.date && <span className="ev-field-error">{errors.date}</span>}
          </div>
          <div className="ev-field">
            <label htmlFor={id('enddate')}>End date <span className="ev-req">*</span></label>
            <input
              id={id('enddate')}
              type="date"
              value={form.endDate}
              min={form.date || undefined}
              onChange={(e) => update({ endDate: e.target.value })}
              aria-invalid={!!errors.endDate}
            />
            {errors.endDate && <span className="ev-field-error">{errors.endDate}</span>}
          </div>
          {!form.allDay && (
            <>
              <div className="ev-field">
                <label htmlFor={id('time')}>Start time <span className="ev-req">*</span></label>
                <input
                  id={id('time')}
                  type="time"
                  value={form.time}
                  onChange={(e) => update({ time: e.target.value })}
                  aria-invalid={!!errors.time}
                />
                {errors.time && <span className="ev-field-error">{errors.time}</span>}
              </div>
              <div className="ev-field">
                <label htmlFor={id('endtime')}>End time</label>
                <input
                  id={id('endtime')}
                  type="time"
                  value={form.endTime}
                  onChange={(e) => update({ endTime: e.target.value })}
                  aria-invalid={!!errors.endTime}
                />
                {errors.endTime && <span className="ev-field-error">{errors.endTime}</span>}
              </div>
            </>
          )}
        </div>
      </fieldset>

      <fieldset className="ev-fieldset">
        <legend>Location</legend>
        <div className="ev-field">
          <label htmlFor={id('locationtype')}>Location type</label>
          <select
            id={id('locationtype')}
            value={form.locationType}
            onChange={(e) => update({ locationType: e.target.value, roomId: '' })}
          >
            {(meta?.locationTypes || Object.entries(LOCATION_LABELS).map(([key, label]) => ({ key, label }))).map((l) => (
              <option key={l.key} value={l.key}>{l.label}</option>
            ))}
          </select>
        </div>
        {form.locationType === 'classroom' && (
          <div className="ev-field ev-field-wide">
            <label htmlFor={id('room')}>Classroom or room</label>
            <select
              id={id('room')}
              value={form.roomId}
              onChange={(e) => {
                const room = (meta?.classrooms || []).find((r) => String(r.id) === e.target.value);
                update({
                  roomId: e.target.value,
                  location: room ? (room.building ? `${room.name} · ${room.building}` : room.name) : form.location
                });
              }}
            >
              <option value="">Choose a room, or type a custom room below</option>
              {(meta?.classrooms || []).map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}{r.building ? ` · ${r.building}` : ''}{r.capacity ? ` (${r.capacity})` : ''}
                </option>
              ))}
            </select>
            {selectedRoom && <span className="ev-help">Using the school's existing classroom list.</span>}
          </div>
        )}
        {form.locationType === 'online' ? (
          <div className="ev-field ev-field-wide">
            <label htmlFor={id('online')}>Meeting link <span className="ev-req">*</span></label>
            <input
              id={id('online')}
              type="url"
              value={form.onlineUrl}
              onChange={(e) => update({ onlineUrl: e.target.value })}
              placeholder="https://…"
              aria-invalid={!!errors.onlineUrl}
            />
            {errors.onlineUrl && <span className="ev-field-error">{errors.onlineUrl}</span>}
          </div>
        ) : (
          <div className="ev-field ev-field-wide">
            <label htmlFor={id('location')}>Location name {form.locationType !== 'classroom' && <span className="ev-req">*</span>}</label>
            <input
              id={id('location')}
              value={form.location}
              maxLength={200}
              onChange={(e) => update({ location: e.target.value })}
              placeholder={form.locationType === 'campus' ? 'e.g. Main Hall' : 'Where should people go?'}
              aria-invalid={!!errors.location}
            />
            {errors.location && <span className="ev-field-error">{errors.location}</span>}
          </div>
        )}
      </fieldset>

      <fieldset className="ev-fieldset">
        <legend>Audience and visibility</legend>
        <p className="ev-fieldset-hint">Only the selected groups can see this event once it is published.</p>
        <div className="ev-choice-grid">
          {(meta?.audienceRoles || [
            { key: 'students', label: 'Students' },
            { key: 'parents', label: 'Parents / guardians' },
            { key: 'staff', label: 'Staff' }
          ]).map((role) => (
            <button
              type="button"
              key={role.key}
              className={`ev-choice${form.audience.roles.includes(role.key) ? ' is-on' : ''}`}
              aria-pressed={form.audience.roles.includes(role.key)}
              onClick={() => updateAudience({ roles: toggleValue(form.audience.roles, role.key) })}
            >
              <Icon name={role.key === 'students' ? 'grad' : role.key === 'parents' ? 'users' : 'briefcase'} size={16} />
              {role.label}
            </button>
          ))}
        </div>
        {errors.audience && <span className="ev-field-error">{errors.audience}</span>}
        {(form.audience.roles.includes('students') || form.audience.roles.includes('parents')) && (
          <div className="ev-audience-classes">
            <span className="ev-label">Limit to grades, sections or streams <span className="ev-muted">(leave empty for everyone)</span></span>
            <div className="ev-chip-choices" role="group" aria-label="Grades">
              {(meta?.grades || []).map((grade) => (
                <button
                  type="button"
                  key={grade}
                  className={`ev-chip-toggle${form.audience.grades.includes(grade) ? ' is-on' : ''}`}
                  aria-pressed={form.audience.grades.includes(grade)}
                  onClick={() => updateAudience({ grades: toggleValue(form.audience.grades, grade), sections: [], streams: [] })}
                >
                  Grade {grade}
                </button>
              ))}
            </div>
            <div className="ev-grid-2 ev-audience-selects">
              <div className="ev-field">
                <label htmlFor={id('section')}>Sections</label>
                <select
                  id={id('section')}
                  value={form.audience.sections[0] || ''}
                  onChange={(e) => updateAudience({ sections: e.target.value ? [e.target.value] : [] })}
                >
                  <option value="">All sections</option>
                  {sectionOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
              <div className="ev-field">
                <label htmlFor={id('stream')}>Streams</label>
                <select
                  id={id('stream')}
                  value={form.audience.streams[0] || ''}
                  onChange={(e) => updateAudience({ streams: e.target.value ? [e.target.value] : [] })}
                >
                  <option value="">All streams</option>
                  {streamOptions.map((s) => <option key={s} value={s}>{s}</option>)}
                </select>
              </div>
            </div>
          </div>
        )}
        {form.audience.roles.includes('staff') && (
          <div className="ev-audience-classes">
            <span className="ev-label">Staff groups <span className="ev-muted">(leave empty for all staff)</span></span>
            <div className="ev-chip-choices" role="group" aria-label="Staff roles">
              {(meta?.staffRoles || []).map((role) => (
                <button
                  type="button"
                  key={role.key}
                  className={`ev-chip-toggle${form.audience.staffRoles.includes(role.key) ? ' is-on' : ''}`}
                  aria-pressed={form.audience.staffRoles.includes(role.key)}
                  onClick={() => updateAudience({ staffRoles: toggleValue(form.audience.staffRoles, role.key) })}
                >
                  {role.label}
                </button>
              ))}
            </div>
          </div>
        )}
        <div className="ev-audience-summary">
          <Icon name="users" size={15} />
          <span>{audienceSummary}</span>
        </div>
      </fieldset>

      <fieldset className="ev-fieldset">
        <legend>Registration</legend>
        <label className={`ev-switch${!canRegister ? ' is-disabled' : ''}`}>
          <input
            type="checkbox"
            checked={form.registrationEnabled}
            disabled={!canRegister}
            onChange={(e) => update({ registrationEnabled: e.target.checked })}
          />
          <span className="ev-switch-track" aria-hidden="true" />
          <span>Require registration to attend</span>
        </label>
        {!canRegister && <p className="ev-help">Add students or parents to the audience to use registration.</p>}
        {form.registrationEnabled && canRegister && (
          <div className="ev-grid-2 ev-registration-grid">
            <div className="ev-field">
              <label htmlFor={id('deadline')}>Registration deadline</label>
              <input
                id={id('deadline')}
                type="date"
                value={form.registrationDeadline}
                max={form.date || undefined}
                onChange={(e) => update({ registrationDeadline: e.target.value })}
                aria-invalid={!!errors.registrationDeadline}
              />
              {errors.registrationDeadline && <span className="ev-field-error">{errors.registrationDeadline}</span>}
              <span className="ev-help">Leave empty to keep registration open until the event.</span>
            </div>
            <div className="ev-field">
              <label htmlFor={id('capacity')}>Maximum participants</label>
              <input
                id={id('capacity')}
                type="number"
                min="0"
                step="1"
                value={form.capacity}
                onChange={(e) => update({ capacity: Math.max(0, Number(e.target.value) || 0) })}
              />
              <span className="ev-help">0 means unlimited. Capacity is enforced on the server.</span>
            </div>
          </div>
        )}
      </fieldset>

      <fieldset className="ev-fieldset">
        <legend>Organizer, contact and notes</legend>
        <div className="ev-grid-2">
          <div className="ev-field">
            <label htmlFor={id('organizer')}>Organizer</label>
            <select
              id={id('organizer')}
              value={form.organizerId}
              onChange={(e) => {
                const organiser = (meta?.organizers || []).find((o) => String(o.id) === e.target.value);
                update({ organizerId: e.target.value, organizerName: organiser ? organiser.name : form.organizerName });
              }}
            >
              <option value="">{form.organizerName || 'Choose an organizer'}</option>
              {(meta?.organizers || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </div>
          <div className="ev-field">
            <label htmlFor={id('contact')}>Contact person</label>
            <input id={id('contact')} value={form.contactPerson} maxLength={120} onChange={(e) => update({ contactPerson: e.target.value })} />
          </div>
          <div className="ev-field">
            <label htmlFor={id('contactemail')}>Contact email</label>
            <input
              id={id('contactemail')}
              type="email"
              value={form.contactEmail}
              onChange={(e) => update({ contactEmail: e.target.value })}
              aria-invalid={!!errors.contactEmail}
            />
            {errors.contactEmail && <span className="ev-field-error">{errors.contactEmail}</span>}
          </div>
          <div className="ev-field">
            <label htmlFor={id('contactphone')}>Contact phone</label>
            <input id={id('contactphone')} value={form.contactPhone} maxLength={40} onChange={(e) => update({ contactPhone: e.target.value })} />
          </div>
        </div>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('prep')}>Preparation instructions</label>
          <textarea id={id('prep')} rows={3} value={form.preparationInstructions} onChange={(e) => update({ preparationInstructions: e.target.value })} placeholder="What should participants bring or prepare?" />
        </div>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('participation')}>Accessibility and participation notes</label>
          <textarea id={id('participation')} rows={3} value={form.participationNotes} onChange={(e) => update({ participationNotes: e.target.value })} placeholder="Accessibility, transport or participation details" />
        </div>
        <div className="ev-field ev-field-wide">
          <label htmlFor={id('internal')}>Staff-only notes</label>
          <textarea id={id('internal')} rows={3} value={form.internalNotes} onChange={(e) => update({ internalNotes: e.target.value })} placeholder="Never shown to students or families" />
          <span className="ev-help">Internal notes are visible only to staff who can manage this event.</span>
        </div>
      </fieldset>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

function EventPreview({ open, onClose, form, meta }) {
  const category = (meta?.categories || []).find((c) => c.key === form.category);
  const tone = category?.tone || 'slate';
  const location = form.locationType === 'online'
    ? form.onlineUrl || 'Online event'
    : form.location || 'Location to be announced';
  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Event preview"
      placement="right"
      maxWidth={620}
      zIndex={1200}
      footer={(
        <div className="ev-modal-actions">
          <span className="ev-muted">Unsaved preview</span>
          <span className="ev-modal-spacer" />
          <button type="button" className="btn btn-outline" onClick={onClose}>Back to editor</button>
        </div>
      )}
    >
      <article className="ev-detail ev-preview">
        {form.coverImage && (
          <div className="ev-detail-cover-wrap">
            <img className="ev-detail-cover" src={assetUrl(form.coverImage)} alt="" />
          </div>
        )}
        <div className="ev-detail-top">
          <span className={`ev-cat ev-tone-${tone}`}>{category?.label || form.category}</span>
          <span className="ev-preview-note">What your audience will see</span>
        </div>
        <h2 className="ev-detail-title">{form.title || 'Untitled event'}</h2>
        {form.summary && <p className="ev-detail-summary">{form.summary}</p>}

        <dl className="ev-facts">
          <div>
            <dt><Icon name="calendar" size={15} /> When</dt>
            <dd>{dateRange(form)}</dd>
          </div>
          <div>
            <dt><Icon name="pin" size={15} /> Location</dt>
            <dd>{location}</dd>
          </div>
          <div>
            <dt><Icon name="users" size={15} /> Audience</dt>
            <dd>{audienceText(form.audience, meta?.staffRoles)}</dd>
          </div>
          <div>
            <dt><Icon name="user" size={15} /> Organizer</dt>
            <dd>{form.organizerName || '—'}</dd>
          </div>
        </dl>

        {form.description && (
          <section className="ev-detail-section">
            <h3>About this event</h3>
            <p className="ev-pre">{form.description}</p>
          </section>
        )}
        {form.preparationInstructions && (
          <section className="ev-detail-section">
            <h3>Preparation</h3>
            <p className="ev-pre">{form.preparationInstructions}</p>
          </section>
        )}
        {form.participationNotes && (
          <section className="ev-detail-section">
            <h3>Accessibility and participation</h3>
            <p className="ev-pre">{form.participationNotes}</p>
          </section>
        )}
        {(form.contactPerson || form.contactEmail || form.contactPhone) && (
          <section className="ev-detail-section">
            <h3>Contact</h3>
            <p className="ev-pre">
              {[form.contactPerson, form.contactEmail, form.contactPhone].filter(Boolean).join(' · ')}
            </p>
          </section>
        )}
        {form.registrationEnabled && (
          <section className="ev-detail-section">
            <h3>Registration</h3>
            <p className="ev-pre">
              {form.capacity > 0 ? `${form.capacity} places available` : 'No capacity limit'}
              {form.registrationDeadline ? ` · closes ${fmtDate(form.registrationDeadline, false)}` : ''}
            </p>
          </section>
        )}
      </article>
    </Modal>
  );
}

export default function AdminEvents() {
  const { session } = useAuth();
  const canView = can(session, P.EVENTS_VIEW);
  const canManage = can(session, P.EVENTS_MANAGE);

  const [meta, setMeta] = useState(null);
  const [metaError, setMetaError] = useState('');
  const [overview, setOverview] = useState(null);
  const [events, setEvents] = useState([]);
  const [total, setTotal] = useState(0);
  const [pages, setPages] = useState(1);
  const [page, setPage] = useState(1);
  const [filters, setFilters] = useState(EMPTY_FILTERS);
  const [searchDraft, setSearchDraft] = useState('');
  const [view, setView] = useState('list');
  const [cursor, setCursor] = useState(() => startOfDay(new Date()));
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [reloadTick, setReloadTick] = useState(0);
  const [detail, setDetail] = useState(null);
  const [detailTab, setDetailTab] = useState('details');
  const [participants, setParticipants] = useState(null);
  const [activity, setActivity] = useState(null);
  const [editor, setEditor] = useState(null);
  const [confirm, setConfirm] = useState(null);
  const [toast, setToast] = useState(null);
  const [busy, setBusy] = useState('');
  const [coverUploading, setCoverUploading] = useState(false);
  const [exporting, setExporting] = useState(false);

  const requestRef = useRef(0);
  const everLoadedRef = useRef(false);
  const toastTimer = useRef(null);
  const searchTimer = useRef(null);

  const showToast = useCallback((message, type = 'success') => {
    setToast({ message, type, id: Date.now() });
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 4600);
  }, []);

  useEffect(() => () => {
    if (toastTimer.current) clearTimeout(toastTimer.current);
    if (searchTimer.current) clearTimeout(searchTimer.current);
  }, []);

  useEffect(() => {
    let alive = true;
    api.get('/events/meta')
      .then((res) => { if (alive) setMeta(res.data); })
      .catch((err) => { if (alive) setMetaError(errorMessage(err, 'Could not load event options.')); });
    return () => { alive = false; };
  }, []);

  useEffect(() => {
    if (searchTimer.current) clearTimeout(searchTimer.current);
    searchTimer.current = setTimeout(() => {
      setFilters((prev) => (prev.q === searchDraft ? prev : { ...prev, q: searchDraft }));
      setPage(1);
    }, 320);
    return () => { if (searchTimer.current) clearTimeout(searchTimer.current); };
  }, [searchDraft]);

  const listParams = useMemo(() => {
    const params = {};
    for (const key of ['q', 'category', 'status', 'state', 'audience', 'grade', 'section', 'stream', 'organizerId', 'locationType', 'from', 'to', 'attention']) {
      if (filters[key]) params[key] = filters[key];
    }
    if (view === 'list') {
      params.page = page;
      params.limit = PAGE_SIZE;
    } else {
      const range = calendarRange(view, cursor);
      const rangeFrom = ymd(range.from);
      const rangeTo = ymd(range.to);
      params.from = filters.from && filters.from > rangeFrom ? filters.from : rangeFrom;
      params.to = filters.to && filters.to < rangeTo ? filters.to : rangeTo;
      params.limit = 200;
    }
    return params;
  }, [filters, page, view, cursor]);

  const overviewParams = useMemo(() => {
    const params = {};
    for (const key of ['q', 'category', 'audience', 'grade', 'section', 'stream', 'organizerId', 'locationType', 'from', 'to']) {
      if (filters[key]) params[key] = filters[key];
    }
    return params;
  }, [filters]);

  const load = useCallback(async (silent = false) => {
    const requestId = ++requestRef.current;
    if (silent && everLoadedRef.current) setRefreshing(true);
    else setLoading(true);
    setError('');
    try {
      const [listRes, overviewRes] = await Promise.all([
        api.get('/events', { params: listParams }),
        api.get('/events/overview', { params: overviewParams })
      ]);
      if (requestId !== requestRef.current) return;
      setEvents(listRes.data.events || []);
      setTotal(listRes.data.total || 0);
      setPages(listRes.data.pages || 1);
      setOverview(overviewRes.data.overview || null);
    } catch (err) {
      if (requestId !== requestRef.current) return;
      setError(errorMessage(err, 'Could not load events.'));
      if (!everLoadedRef.current) {
        setEvents([]);
        setTotal(0);
      }
    } finally {
      if (requestId === requestRef.current) {
        everLoadedRef.current = true;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [listParams, overviewParams]);

  useEffect(() => { load(false); }, [load, reloadTick]);

  const reload = useCallback((silent = true) => {
    if (silent) load(true);
    else setReloadTick((n) => n + 1);
  }, [load]);

  // ---- Filter helpers -----------------------------------------------------

  const hasFilters = useMemo(
    () => Object.entries(filters).some(([, value]) => value !== '' && value != null),
    [filters]
  );

  function setFilter(key, value) {
    setFilters((prev) => {
      const next = { ...prev, [key]: value };
      if (key === 'grade') {
        next.section = '';
        next.stream = '';
      }
      return next;
    });
    setPage(1);
  }

  function clearFilter(key) {
    if (key === 'q') setSearchDraft('');
    setFilter(key, '');
  }

  function clearFilters() {
    setSearchDraft('');
    setFilters(EMPTY_FILTERS);
    setPage(1);
  }

  function selectStat(key) {
    setPage(1);
    setFilters((prev) => {
      if (key === 'total') return { ...prev, status: '', state: '', attention: '' };
      if (key === 'upcoming') return { ...prev, status: 'published', state: 'upcoming', attention: '' };
      if (key === 'today') return { ...prev, status: 'published', state: 'today', attention: '' };
      if (key === 'past') return { ...prev, status: 'published', state: 'past', attention: '' };
      if (key === 'drafts') {
        const active = prev.status === 'draft' && !prev.state && !prev.attention;
        return { ...prev, status: active ? '' : 'draft', state: '', attention: '' };
      }
      if (key === 'attention') {
        const active = prev.attention === '1';
        return { ...prev, attention: active ? '' : '1', status: '', state: '' };
      }
      return prev;
    });
  }

  const statActive = {
    total: !filters.status && !filters.state && !filters.attention,
    upcoming: filters.status === 'published' && filters.state === 'upcoming',
    today: filters.status === 'published' && filters.state === 'today',
    past: filters.status === 'published' && filters.state === 'past',
    drafts: filters.status === 'draft' && !filters.state && !filters.attention,
    attention: filters.attention === '1'
  };

  const chips = useMemo(() => {
    const categoryLabel = (key) => {
      const found = (meta?.categories || []).find((c) => c.key === key);
      return found ? found.label : key;
    };
    const organizerLabel = (id) => {
      const found = (meta?.organizers || []).find((o) => String(o.id) === String(id));
      return found ? found.name : id;
    };
    const list = [];
    if (filters.q) list.push({ key: 'q', label: `Search: “${filters.q}”` });
    if (filters.category) list.push({ key: 'category', label: categoryLabel(filters.category) });
    if (filters.status) list.push({ key: 'status', label: STATUS_LABELS[filters.status] || filters.status });
    if (filters.state) list.push({ key: 'state', label: STATE_LABELS[filters.state] || filters.state });
    if (filters.attention === '1') list.push({ key: 'attention', label: 'Needs attention' });
    if (filters.audience) list.push({ key: 'audience', label: `${filters.audience[0].toUpperCase()}${filters.audience.slice(1)}` });
    if (filters.grade) list.push({ key: 'grade', label: `Grade ${filters.grade}` });
    if (filters.section) list.push({ key: 'section', label: `Section ${filters.section}` });
    if (filters.stream) list.push({ key: 'stream', label: `Stream ${filters.stream}` });
    if (filters.organizerId) list.push({ key: 'organizerId', label: organizerLabel(filters.organizerId) });
    if (filters.locationType) list.push({ key: 'locationType', label: LOCATION_LABELS[filters.locationType] || filters.locationType });
    if (filters.from) list.push({ key: 'from', label: `From ${fmtDate(filters.from, false)}` });
    if (filters.to) list.push({ key: 'to', label: `To ${fmtDate(filters.to, false)}` });
    return list;
  }, [filters, meta]);

  // ---- View navigation ----------------------------------------------------

  function shiftCalendar(delta) {
    setCursor((prev) => {
      if (view === 'month') return new Date(prev.getFullYear(), prev.getMonth() + delta, 1);
      if (view === 'week') return addDays(prev, delta * 7);
      return addDays(prev, delta);
    });
  }

  function goToday() {
    setCursor(startOfDay(new Date()));
    setPage(1);
  }

  function openDay(day) {
    setCursor(startOfDay(day));
    setView('day');
    setPage(1);
  }

  function changeView(next) {
    if (next === view) return;
    setView(next);
    setPage(1);
    if (next === 'month') setCursor((prev) => new Date(prev.getFullYear(), prev.getMonth(), 1));
  }

  // ---- Detail -------------------------------------------------------------

  async function loadParticipants(event) {
    if (!event) return;
    setParticipants({ loading: true, items: [], registered: event.registrationCount || 0, capacity: event.capacity || 0 });
    try {
      const res = await api.get(`/events/${event._id}/registrations`);
      setParticipants({
        loading: false,
        items: res.data.participants || [],
        registered: res.data.registered || 0,
        capacity: res.data.capacity || 0,
        error: ''
      });
    } catch (err) {
      setParticipants({
        loading: false,
        items: [],
        registered: event.registrationCount || 0,
        capacity: event.capacity || 0,
        error: errorMessage(err, 'Could not load participants.')
      });
    }
  }

  async function loadActivity(event) {
    if (!event) return;
    setActivity({ loading: true, items: [] });
    try {
      const res = await api.get(`/events/${event._id}/activity`);
      setActivity({ loading: false, items: res.data.activity || [], error: '' });
    } catch (err) {
      setActivity({ loading: false, items: [], error: errorMessage(err, 'Could not load activity.') });
    }
  }

  async function openDetail(event, tab = 'details') {
    if (!event) return;
    setDetail(event);
    setDetailTab(tab);
    setParticipants(null);
    setActivity(null);
    try {
      const res = await api.get(`/events/${event._id}`);
      const full = res.data.event;
      setDetail(full);
      if (tab === 'participants') loadParticipants(full);
      if (tab === 'activity') loadActivity(full);
    } catch (err) {
      showToast(errorMessage(err, 'Could not load the event.'), 'error');
      setDetail(null);
    }
  }

  function switchDetailTab(tab) {
    setDetailTab(tab);
    if (tab === 'participants' && !participants) loadParticipants(detail);
    if (tab === 'activity' && !activity) loadActivity(detail);
  }

  // ---- Editor -------------------------------------------------------------

  function openCreate() {
    if (!canManage) return;
    const form = blankForm(session);
    setEditor({
      mode: 'create',
      id: null,
      form,
      initial: JSON.parse(JSON.stringify(form)),
      errors: {},
      serverError: '',
      saving: false,
      previewOpen: false
    });
  }

  async function openEdit(event) {
    if (!event || !canManage) return;
    setBusy(`edit:${event._id}`);
    try {
      const res = await api.get(`/events/${event._id}`);
      const full = res.data.event;
      setDetail(null);
      const form = formFromEvent(full);
      setEditor({
        mode: 'edit',
        id: full._id,
        originalStatus: full.status,
        form,
        initial: JSON.parse(JSON.stringify(form)),
        errors: {},
        serverError: '',
        saving: false,
        previewOpen: false
      });
    } catch (err) {
      showToast(errorMessage(err, 'Could not open the event.'), 'error');
    } finally {
      setBusy('');
    }
  }

  function updateEditor(patch) {
    setEditor((prev) => {
      if (!prev) return prev;
      return { ...prev, form: { ...prev.form, ...patch }, errors: {}, serverError: '' };
    });
  }

  function requestCloseEditor() {
    if (!editor || editor.saving) return;
    const dirty = JSON.stringify(editor.form) !== JSON.stringify(editor.initial);
    if (dirty) setConfirm({ kind: 'discard' });
    else setEditor(null);
  }

  async function uploadCover(file) {
    setCoverUploading(true);
    try {
      const fd = new FormData();
      fd.append('cover', file);
      const res = await api.post('/events/cover', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
      updateEditor({ coverImage: res.data.path });
    } catch (err) {
      showToast(errorMessage(err, 'Could not upload that image.'), 'error');
    } finally {
      setCoverUploading(false);
    }
  }

  async function saveEditor(publish) {
    if (!editor || editor.saving) return;
    const errors = validateForm(editor.form);
    if (Object.keys(errors).length) {
      setEditor((prev) => ({ ...prev, errors }));
      return;
    }
    setEditor((prev) => ({ ...prev, saving: true, errors: {}, serverError: '' }));
    try {
      const payload = { ...editor.form, capacity: Number(editor.form.capacity) || 0 };
      let saved;
      if (editor.mode === 'create') {
        const res = await api.post('/events', { ...payload, publish: !!publish });
        saved = res.data.event;
        showToast(publish ? 'Event published and notifications queued.' : 'Draft saved.', 'success');
      } else {
        const res = await api.put(`/events/${editor.id}`, payload);
        saved = res.data.event;
        if (publish && saved.status === 'draft') {
          const pub = await api.post(`/events/${saved._id}/publish`, {});
          saved = pub.data.event;
          showToast('Event published and notifications queued.', 'success');
        } else {
          showToast('Changes saved.', 'success');
        }
      }
      setEditor(null);
      setDetail(saved);
      setDetailTab('details');
      setParticipants(null);
      setActivity(null);
      reload(true);
    } catch (err) {
      const data = err.response && err.response.data;
      setEditor((prev) => (prev ? {
        ...prev,
        saving: false,
        errors: data && Array.isArray(data.errors)
          ? Object.fromEntries(data.errors.map((msg, i) => [`server-${i}`, msg]))
          : prev.errors,
        serverError: errorMessage(err, 'Could not save the event.')
      } : prev));
    }
  }

  // ---- Lifecycle actions --------------------------------------------------

  async function duplicateEvent(event) {
    if (!event || busy) return;
    setBusy(`duplicate:${event._id}`);
    try {
      const res = await api.post(`/events/${event._id}/duplicate`, {});
      showToast('A draft copy has been created.', 'success');
      setDetail(res.data.event);
      setDetailTab('details');
      setParticipants(null);
      setActivity(null);
      reload(true);
    } catch (err) {
      showToast(errorMessage(err, 'Could not duplicate the event.'), 'error');
    } finally {
      setBusy('');
    }
  }

  function requestAction(kind, event) {
    if (kind === 'view') return openDetail(event);
    if (kind === 'edit') return openEdit(event);
    if (kind === 'duplicate') return duplicateEvent(event);
    if (kind === 'participants') return openDetail(event, 'participants');
    if (kind === 'activity') return openDetail(event, 'activity');
    return setConfirm({ kind, event, reason: '' });
  }

  async function confirmAction() {
    if (!confirm) return;
    if (confirm.kind === 'discard') {
      setConfirm(null);
      setEditor(null);
      return;
    }
    const { kind, event } = confirm;
    if (!event) return;
    setConfirm((prev) => ({ ...prev, working: true }));
    setBusy(`${kind}:${event._id}`);
    try {
      let res;
      if (kind === 'publish') res = await api.post(`/events/${event._id}/publish`, {});
      else if (kind === 'unpublish') res = await api.post(`/events/${event._id}/unpublish`, {});
      else if (kind === 'cancel') res = await api.post(`/events/${event._id}/cancel`, { reason: confirm.reason || '' });
      else if (kind === 'delete') res = await api.delete(`/events/${event._id}`);
      else throw new Error('Unknown action.');

      if (kind === 'delete') {
        showToast('Draft deleted.', 'success');
        setDetail(null);
      } else {
        const updated = res.data.event;
        setDetail(updated);
        setDetailTab('details');
        setParticipants(null);
        setActivity(null);
        showToast(
          kind === 'publish'
            ? `Event published${res.data.notification ? ` · queued for ${res.data.notification.count} recipients` : ''}.`
            : kind === 'unpublish'
              ? 'Event returned to draft. Students and families can no longer see it.'
              : `Event cancelled${res.data.notification ? ` · ${res.data.notification.count} people notified` : ''}.`,
          'success'
        );
      }
      setConfirm(null);
      reload(true);
    } catch (err) {
      showToast(errorMessage(err, 'Could not complete that action.'), 'error');
      setConfirm((prev) => (prev ? { ...prev, working: false } : prev));
    } finally {
      setBusy('');
    }
  }

  // ---- Export -------------------------------------------------------------

  async function exportCsv() {
    if (exporting) return;
    setExporting(true);
    try {
      const params = {};
      for (const key of ['q', 'category', 'status', 'state', 'audience', 'grade', 'section', 'stream', 'organizerId', 'locationType', 'from', 'to', 'attention']) {
        if (filters[key]) params[key] = filters[key];
      }
      const res = await api.get('/events/export', { params, responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `school-events-${ymd(new Date())}.csv`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      showToast('CSV exported.', 'success');
    } catch (err) {
      showToast(errorMessage(err, 'Could not export events.'), 'error');
    } finally {
      setExporting(false);
    }
  }

  // ---- Row actions --------------------------------------------------------

  function rowActions(event) {
    const items = [
      { label: 'View details', icon: 'eye', onClick: () => requestAction('view', event) }
    ];
    if (canManage && event.canManage && event.status !== 'cancelled') {
      items.push({ label: 'Edit event', icon: 'edit', onClick: () => requestAction('edit', event) });
    }
    if (canManage && event.canManage && event.status === 'draft') {
      items.push({ label: 'Publish event', icon: 'send', onClick: () => requestAction('publish', event) });
    }
    if (canManage && event.canManage && event.status === 'published') {
      items.push({ label: 'Return to draft', icon: 'x', onClick: () => requestAction('unpublish', event) });
      items.push({ label: 'Cancel event', icon: 'alertTriangle', danger: true, onClick: () => requestAction('cancel', event) });
    }
    if (canManage) {
      items.push({ label: 'Duplicate', icon: 'copy', onClick: () => requestAction('duplicate', event) });
    }
    if (event.canManage && event.registrationEnabled) {
      items.push({ label: 'Participants', icon: 'users', onClick: () => requestAction('participants', event) });
    }
    if (event.canManage) {
      items.push({ label: 'Activity history', icon: 'history', onClick: () => requestAction('activity', event) });
    }
    if (canManage && event.canManage && event.status === 'draft') {
      items.push({ divider: true });
      items.push({ label: 'Delete draft', icon: 'trash', danger: true, onClick: () => requestAction('delete', event) });
    }
    return items;
  }

  // ---- Render helpers -----------------------------------------------------

  const range = calendarRange(view, cursor);
  const rangeLabel = view === 'day' ? fmtDate(ymd(range.from)) : `${fmtDate(ymd(range.from), false)} – ${fmtDate(ymd(range.to), false)}`;
  const firstRun = !hasFilters && overview && overview.total === 0;
  const noResults = !loading && !error && events.length === 0;
  const activeViewLabel = view === 'list' ? 'List' : view === 'month' ? 'Month' : view === 'week' ? 'Week' : 'Day';
  const filteredCountLabel = hasFilters
    ? `${total} event${total === 1 ? '' : 's'} match your filters`
    : `${total} event${total === 1 ? '' : 's'} in this school`;

  const confirmCopy = useMemo(() => {
    if (!confirm) return null;
    if (confirm.kind === 'discard') {
      return {
        title: 'Discard changes?',
        text: 'Unsaved changes to this event will be lost.',
        confirmLabel: 'Discard changes',
        danger: true
      };
    }
    if (confirm.kind === 'publish') {
      return {
        title: 'Publish this event?',
        text: 'The event becomes visible to its audience. A notification is queued for the intended students, families and staff. Publishing the same event again will not send a duplicate announcement.',
        confirmLabel: 'Publish event'
      };
    }
    if (confirm.kind === 'unpublish') {
      return {
        title: 'Return this event to draft?',
        text: 'Students and families will no longer see it. Existing registrations, the event record and its activity history are preserved.',
        confirmLabel: 'Return to draft'
      };
    }
    if (confirm.kind === 'cancel') {
      return {
        title: 'Cancel this event?',
        text: 'The event stays in the school record with a Cancelled status. Its audience is notified. This cannot be undone.',
        confirmLabel: 'Cancel event',
        danger: true
      };
    }
    if (confirm.kind === 'delete') {
      return {
        title: 'Delete this draft?',
        text: 'The draft will be permanently removed. Published events cannot be deleted through this action.',
        confirmLabel: 'Delete draft',
        danger: true
      };
    }
    return null;
  }, [confirm]);

  useEffect(() => {
    if (!editor) return undefined;
    const dirty = JSON.stringify(editor.form) !== JSON.stringify(editor.initial);
    if (!dirty) return undefined;
    const onBeforeUnload = (e) => {
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [editor]);

  if (!canView) {
    return (
      <div className="page fade-in ev-page">
        <div className="ev-state ev-state-error">
          <div className="ev-state-icon"><Icon name="shield" size={30} /></div>
          <h2>Events are not available to your role</h2>
          <p>Ask a school administrator if you need access to the school calendar.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="page fade-in ev-page">
      <header className="ev-hero">
        <div className="ev-hero-main">
          <div className="ev-eyebrow"><Icon name="calendar" size={14} /> School calendar</div>
          <h1 className="ev-title">School Events</h1>
          <p className="ev-subtitle">Plan, organize, publish, and manage important school activities in one place.</p>
        </div>
        <div className="ev-hero-actions">
          {canManage && (
            <button type="button" className="btn btn-primary ev-create" onClick={openCreate}>
              <Icon name="plus" size={16} /> Create Event
            </button>
          )}
          <div className="ev-view-switch" role="group" aria-label="Event view">
            <button type="button" className={view === 'list' ? 'is-active' : ''} onClick={() => changeView('list')} aria-pressed={view === 'list'}>
              <Icon name="table" size={15} /> List
            </button>
            <button type="button" className={view === 'month' ? 'is-active' : ''} onClick={() => changeView('month')} aria-pressed={view === 'month'}>
              <Icon name="calendar" size={15} /> Month
            </button>
            <button type="button" className={view === 'week' ? 'is-active' : ''} onClick={() => changeView('week')} aria-pressed={view === 'week'}>
              <Icon name="grid" size={15} /> Week
            </button>
            <button type="button" className={view === 'day' ? 'is-active' : ''} onClick={() => changeView('day')} aria-pressed={view === 'day'}>
              <Icon name="sun" size={15} /> Day
            </button>
          </div>
          <div className="ev-search">
            <Icon name="search" size={16} />
            <input
              type="search"
              value={searchDraft}
              onChange={(e) => setSearchDraft(e.target.value)}
              placeholder="Search events, organizers or places"
              aria-label="Search events"
            />
          </div>
          <RowMenu
            label="More actions"
            title="More actions"
            align="end"
            items={[
              { label: exporting ? 'Exporting…' : 'Export CSV', icon: 'export', onClick: exportCsv, disabled: exporting },
              { label: 'Refresh', icon: 'refresh', onClick: () => reload(true) },
              { divider: true },
              { label: 'Clear filters', icon: 'filter', onClick: clearFilters, disabled: !hasFilters }
            ]}
          />
        </div>
      </header>

      {metaError && (
        <div className="ev-banner ev-banner-error" role="alert">
          <Icon name="alertTriangle" size={16} />
          <span>{metaError} Filters and the event form may be incomplete.</span>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => window.location.reload()}>Reload</button>
        </div>
      )}

      <section className="ev-stats" aria-label="Event overview">
        <StatCard icon="calendar" label="Total events" value={overview?.total} hint="All events in scope" tone="blue" active={statActive.total} onClick={() => selectStat('total')} />
        <StatCard icon="clock" label="Upcoming" value={overview?.upcoming} hint="Published, starting after today" tone="indigo" active={statActive.upcoming} onClick={() => selectStat('upcoming')} />
        <StatCard icon="sun" label="Happening today" value={overview?.today} hint="Published events running today" tone="amber" active={statActive.today} onClick={() => selectStat('today')} />
        <StatCard icon="history" label="Past events" value={overview?.past} hint="Published events that have ended" tone="slate" active={statActive.past} onClick={() => selectStat('past')} />
        <StatCard icon="edit" label="Drafts" value={overview?.drafts} hint="Unpublished — visible to authorized staff" tone="violet" active={statActive.drafts} onClick={() => selectStat('drafts')} />
        <StatCard icon="alertTriangle" label="Needs attention" value={overview?.attention} hint="Drafts that are past their date or have been waiting 14+ days" tone="red" active={statActive.attention} onClick={() => selectStat('attention')} />
      </section>
      <p className="ev-stats-note">
        Counts describe the selected filters, not just this page. Drafts are visible only to their author and school leadership.
      </p>

      <section className="ev-workspace">
        <div className="ev-filterbar" aria-label="Event filters">
          <label className="ev-filter">
            <span>Category</span>
            <select value={filters.category} onChange={(e) => setFilter('category', e.target.value)}>
              <option value="">All categories</option>
              {(meta?.categories || []).map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
          <label className="ev-filter">
            <span>Status</span>
            <select value={filters.status} onChange={(e) => setFilter('status', e.target.value)}>
              <option value="">Any status</option>
              <option value="draft">Draft</option>
              <option value="published">Published</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </label>
          <label className="ev-filter">
            <span>Event state</span>
            <select value={filters.state} onChange={(e) => setFilter('state', e.target.value)}>
              <option value="">Any state</option>
              <option value="upcoming">Upcoming</option>
              <option value="ongoing">Ongoing</option>
              <option value="today">Happening today</option>
              <option value="past">Completed</option>
            </select>
          </label>
          <label className="ev-filter">
            <span>Audience</span>
            <select value={filters.audience} onChange={(e) => setFilter('audience', e.target.value)}>
              <option value="">Everyone</option>
              <option value="students">Students</option>
              <option value="parents">Parents</option>
              <option value="staff">Staff</option>
            </select>
          </label>
          <label className="ev-filter">
            <span>Grade</span>
            <select value={filters.grade} onChange={(e) => setFilter('grade', e.target.value)}>
              <option value="">All grades</option>
              {(meta?.grades || []).map((g) => <option key={g} value={g}>Grade {g}</option>)}
            </select>
          </label>
          <label className="ev-filter">
            <span>Section</span>
            <select value={filters.section} onChange={(e) => setFilter('section', e.target.value)}>
              <option value="">All sections</option>
              {(((meta?.classes || []).find((c) => String(c.grade) === String(filters.grade))?.sections) || meta?.sections || []).map((s) => (
                <option key={s} value={s}>Section {s}</option>
              ))}
            </select>
          </label>
          <label className="ev-filter">
            <span>Stream</span>
            <select value={filters.stream} onChange={(e) => setFilter('stream', e.target.value)}>
              <option value="">All streams</option>
              {(((meta?.classes || []).find((c) => String(c.grade) === String(filters.grade))?.streams) || meta?.streams || []).map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="ev-filter">
            <span>Organizer</span>
            <select value={filters.organizerId} onChange={(e) => setFilter('organizerId', e.target.value)}>
              <option value="">Anyone</option>
              {(meta?.organizers || []).map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
            </select>
          </label>
          <label className="ev-filter">
            <span>Location</span>
            <select value={filters.locationType} onChange={(e) => setFilter('locationType', e.target.value)}>
              <option value="">Anywhere</option>
              {Object.entries(LOCATION_LABELS).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="ev-filter ev-filter-date">
            <span>From</span>
            <input type="date" value={filters.from} onChange={(e) => setFilter('from', e.target.value)} />
          </label>
          <label className="ev-filter ev-filter-date">
            <span>To</span>
            <input type="date" value={filters.to} onChange={(e) => setFilter('to', e.target.value)} />
          </label>
          <button type="button" className="btn btn-sm btn-outline ev-clear" onClick={clearFilters} disabled={!hasFilters}>
            Clear filters
          </button>
        </div>

        {chips.length > 0 && (
          <div className="ev-chips" aria-label="Active filters">
            {chips.map((chip) => (
              <button type="button" className="ev-chip" key={chip.key} onClick={() => clearFilter(chip.key)} aria-label={`Remove ${chip.label} filter`}>
                {chip.label}
                <Icon name="x" size={12} />
              </button>
            ))}
            <button type="button" className="ev-chip ev-chip-clear" onClick={clearFilters}>Clear all</button>
          </div>
        )}

        <div className="ev-toolbar">
          <div className="ev-toolbar-copy">
            <strong>{view === 'list' ? filteredCountLabel : `${events.length} event${events.length === 1 ? '' : 's'} in ${rangeLabel}`}</strong>
            <span>{view === 'list' ? 'Server-filtered, newest records included' : `${activeViewLabel} view · events that span this period stay visible`}</span>
          </div>
          {refreshing && <span className="ev-refreshing"><span className="spinner spinner-sm" /> Updating…</span>}
        </div>

        {error && (
          <div className="ev-state ev-state-error" role="alert">
            <div className="ev-state-icon"><Icon name="alertTriangle" size={28} /></div>
            <h3>We couldn't load the event calendar</h3>
            <p>{error}</p>
            <button type="button" className="btn btn-primary" onClick={() => load(false)}>Try again</button>
          </div>
        )}

        {!error && loading && <LoadingSkeleton />}

        {!error && !loading && noResults && firstRun && (
          <EmptyState
            icon="calendar"
            title="Your school calendar starts here."
            text={canManage
              ? 'Create your first event to share dates, activities and announcements with the right people.'
              : 'No events are currently available to you. Check back after the school publishes its calendar.'}
            action={canManage ? <button type="button" className="btn btn-primary" onClick={openCreate}><Icon name="plus" size={15} /> Create Event</button> : null}
            secondary={!canManage ? <span className="ev-muted">Read-only access</span> : null}
          />
        )}

        {!error && !loading && noResults && !firstRun && (
          <EmptyState
            icon="search"
            title={view === 'list' ? 'No events match your filters.' : 'No events in this period.'}
            text={view === 'list'
              ? 'Try a different search, date range or category — or clear the filters to see the whole calendar.'
              : 'The selected filters and visible period do not contain events. Move to another date or clear filters.'}
            action={<button type="button" className="btn btn-primary" onClick={clearFilters}>Clear filters</button>}
            secondary={
              view !== 'list'
                ? <button type="button" className="btn btn-outline" onClick={goToday}>Go to today</button>
                : null
            }
          />
        )}

        {!error && !loading && events.length > 0 && view === 'list' && (
          <>
            <div className="ev-table-wrap">
              <table className="ev-table">
                <thead>
                  <tr>
                    <th scope="col">Event</th>
                    <th scope="col">Date &amp; time</th>
                    <th scope="col">Location</th>
                    <th scope="col">Audience</th>
                    <th scope="col">Organizer</th>
                    <th scope="col">Status</th>
                    <th scope="col">Registration</th>
                    <th scope="col" className="ev-actions-head">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {events.map((event) => (
                    <tr key={event._id} onClick={() => openDetail(event)}>
                      <td data-label="Event">
                        <div className="ev-event-cell">
                          <span className={`ev-event-thumb ev-tone-${event.categoryTone || 'slate'}`}>
                            {event.coverImage
                              ? <img src={assetUrl(event.coverImage)} alt="" />
                              : <Icon name="calendar" size={17} />}
                          </span>
                          <span className="ev-event-copy">
                            <button
                              type="button"
                              className="ev-event-title"
                              onClick={(e) => { e.stopPropagation(); openDetail(event); }}
                            >
                              {event.title}
                            </button>
                            <span className="ev-event-sub">
                              <span className={`ev-cat ev-tone-${event.categoryTone || 'slate'}`}>{event.categoryLabel}</span>
                              {event.isToday && <span className="ev-today-dot">Today</span>}
                            </span>
                          </span>
                        </div>
                      </td>
                      <td data-label="Date & time">
                        <span className="ev-strong">{fmtDate(event.date)}</span>
                        <span className="ev-sub">{event.allDay ? 'All day' : `${fmtTime(event.time) || 'Any time'}${event.endTime ? ` – ${fmtTime(event.endTime)}` : ''}`}</span>
                        {event.endDate && event.endDate !== event.date && <span className="ev-sub">until {fmtDate(event.endDate, false)}</span>}
                      </td>
                      <td data-label="Location">
                        <span className="ev-cell-with-icon">
                          <Icon name={event.locationType === 'online' ? 'video' : 'pin'} size={14} />
                          {event.location || '—'}
                        </span>
                      </td>
                      <td data-label="Audience"><span className="ev-cell-wrap">{event.audienceLabel}</span></td>
                      <td data-label="Organizer"><span className="ev-cell-wrap">{event.organizerName || event.createdByName || '—'}</span></td>
                      <td data-label="Status">
                        <span className="ev-badge-row">
                          <Badge tone={statusTone(event)}>{statusLabel(event)}</Badge>
                          {event.status === 'published' && <Badge tone={stateTone(event.state)}>{STATE_LABELS[event.state] || event.state}</Badge>}
                        </span>
                      </td>
                      <td data-label="Registration">
                        {event.registrationEnabled ? (
                          <span className="ev-reg-cell">
                            <span>{event.registrationCount}{event.capacity > 0 ? ` / ${event.capacity}` : ''}</span>
                            <span className="ev-sub">
                              {event.registrationOpen ? 'Open' : event.capacity > 0 && event.registrationCount >= event.capacity ? 'Full' : 'Closed'}
                            </span>
                          </span>
                        ) : <span className="ev-muted">Not required</span>}
                      </td>
                      <td data-label="Actions" className="ev-actions-cell" onClick={(e) => e.stopPropagation()}>
                        <button type="button" className="btn btn-sm btn-outline" onClick={() => openDetail(event)}>View</button>
                        <RowMenu title="Event actions" align="end" items={rowActions(event)} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {pages > 1 && (
              <nav className="ev-pagination" aria-label="Event pagination">
                <button type="button" className="btn btn-sm btn-outline" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  <Icon name="chevronLeft" size={14} /> Previous
                </button>
                <span>Page {page} of {pages}</span>
                <button type="button" className="btn btn-sm btn-outline" disabled={page >= pages} onClick={() => setPage((p) => Math.min(pages, p + 1))}>
                  Next <Icon name="chevronRight" size={14} />
                </button>
              </nav>
            )}
          </>
        )}

        {!error && !loading && events.length > 0 && view === 'month' && (
          <MonthCalendar
            events={events}
            cursor={cursor}
            onShift={shiftCalendar}
            onToday={goToday}
            onDay={openDay}
            onOpen={openDetail}
          />
        )}
        {!error && !loading && events.length > 0 && view === 'week' && (
          <WeekCalendar
            events={events}
            cursor={cursor}
            onShift={shiftCalendar}
            onToday={goToday}
            onDay={openDay}
            onOpen={openDetail}
          />
        )}
        {!error && !loading && events.length > 0 && view === 'day' && (
          <DayCalendar
            events={events}
            cursor={cursor}
            onShift={shiftCalendar}
            onToday={goToday}
            onOpen={openDetail}
          />
        )}
      </section>

      {/* Detail drawer */}
      <Modal
        open={!!detail}
        onClose={() => setDetail(null)}
        title="Event details"
        placement="right"
        maxWidth={600}
        zIndex={1000}
        closeOnEsc={!confirm}
        footer={detail ? (
          <div className="ev-modal-actions">
            <button type="button" className="btn btn-outline" onClick={() => setDetail(null)}>Close</button>
            <span className="ev-modal-spacer" />
            {canManage && <button type="button" className="btn btn-outline" disabled={busy === `duplicate:${detail._id}`} onClick={() => duplicateEvent(detail)}>Duplicate</button>}
            {detail.canManage && detail.status !== 'cancelled' && (
              <button type="button" className="btn btn-outline" onClick={() => openEdit(detail)}>Edit</button>
            )}
            {detail.canManage && detail.status === 'draft' && (
              <button type="button" className="btn btn-outline" onClick={() => setConfirm({ kind: 'delete', event: detail })}>Delete draft</button>
            )}
            {detail.canManage && detail.status === 'published' && (
              <button type="button" className="btn btn-outline" onClick={() => setConfirm({ kind: 'unpublish', event: detail })}>Return to draft</button>
            )}
            {detail.canManage && detail.status === 'published' && (
              <button type="button" className="btn btn-outline ev-danger-outline" onClick={() => setConfirm({ kind: 'cancel', event: detail, reason: '' })}>Cancel event</button>
            )}
            {detail.canManage && detail.status === 'draft' && (
              <button type="button" className="btn btn-primary" onClick={() => setConfirm({ kind: 'publish', event: detail })}>Publish</button>
            )}
          </div>
        ) : null}
      >
        {detail && (
          <article className="ev-detail">
            {detail.coverImage && (
              <div className="ev-detail-cover-wrap">
                <img className="ev-detail-cover" src={assetUrl(detail.coverImage)} alt="" />
              </div>
            )}
            <div className="ev-detail-top">
              <div className="ev-badge-row">
                <Badge tone={statusTone(detail)}>{statusLabel(detail)}</Badge>
                {detail.status === 'published' && <Badge tone={stateTone(detail.state)}>{STATE_LABELS[detail.state] || detail.state}</Badge>}
                {detail.registrationEnabled && (
                  <Badge tone={detail.registrationOpen ? 'blue' : 'slate'}>
                    {detail.registrationOpen ? 'Registration open' : 'Registration closed'}
                  </Badge>
                )}
              </div>
              <h2 className="ev-detail-title">{detail.title}</h2>
              {detail.summary && <p className="ev-detail-summary">{detail.summary}</p>}
              {countdownText(detail) && (
                <p className="ev-countdown"><Icon name="clock" size={15} /> {countdownText(detail)}</p>
              )}
            </div>

            {detail.status === 'draft' && (
              <div className="ev-banner ev-banner-draft">
                <Icon name="edit" size={16} />
                <span>Draft — only visible to authorized staff. Publish it when it is ready for its audience.</span>
              </div>
            )}
            {detail.status === 'cancelled' && (
              <div className="ev-banner ev-banner-cancel" role="status">
                <Icon name="alertTriangle" size={16} />
                <span>
                  Cancelled {formatDateTime(detail.cancelledAt)}{detail.cancelledByName ? ` by ${detail.cancelledByName}` : ''}.
                  {detail.cancellationReason ? ` Reason: ${detail.cancellationReason}` : ''}
                </span>
              </div>
            )}

            <div className="ev-tabs" role="tablist" aria-label="Event detail sections">
              <button type="button" role="tab" aria-selected={detailTab === 'details'} className={detailTab === 'details' ? 'is-active' : ''} onClick={() => switchDetailTab('details')}>Overview</button>
              {detail.canManage && (
                <button type="button" role="tab" aria-selected={detailTab === 'participants'} className={detailTab === 'participants' ? 'is-active' : ''} onClick={() => switchDetailTab('participants')}>Participants</button>
              )}
              {detail.canManage && (
                <button type="button" role="tab" aria-selected={detailTab === 'activity'} className={detailTab === 'activity' ? 'is-active' : ''} onClick={() => switchDetailTab('activity')}>Activity</button>
              )}
            </div>

            {detailTab === 'details' && (
              <div className="ev-tab-panel" role="tabpanel">
                <dl className="ev-facts">
                  <div>
                    <dt><Icon name="calendar" size={15} /> Date and time</dt>
                    <dd>{dateRange(detail)}</dd>
                  </div>
                  <div>
                    <dt><Icon name={detail.locationType === 'online' ? 'video' : 'pin'} size={15} /> Location</dt>
                    <dd>
                      {detail.location || '—'}
                      {detail.locationType === 'online' && detail.onlineUrl && (
                        <a href={detail.onlineUrl} target="_blank" rel="noreferrer" className="ev-link">Join online</a>
                      )}
                    </dd>
                  </div>
                  <div>
                    <dt><Icon name="users" size={15} /> Audience</dt>
                    <dd>{detail.audienceLabel}</dd>
                  </div>
                  <div>
                    <dt><Icon name="user" size={15} /> Organizer</dt>
                    <dd>
                      {detail.organizerName || detail.createdByName || '—'}
                      {detail.contactPerson && <span className="ev-sub">Contact: {detail.contactPerson}</span>}
                      {detail.contactEmail && <a href={`mailto:${detail.contactEmail}`} className="ev-link">{detail.contactEmail}</a>}
                      {detail.contactPhone && <span className="ev-sub">{detail.contactPhone}</span>}
                    </dd>
                  </div>
                  <div>
                    <dt><Icon name="tag" size={15} /> Category</dt>
                    <dd><span className={`ev-cat ev-tone-${detail.categoryTone || 'slate'}`}>{detail.categoryLabel}</span></dd>
                  </div>
                  <div>
                    <dt><Icon name="clipboardList" size={15} /> Registration</dt>
                    <dd>
                      {detail.registrationEnabled ? (
                        <>
                          <span>{detail.registrationCount}{detail.capacity > 0 ? ` / ${detail.capacity}` : ''} registered</span>
                          {detail.registrationDeadline && <span className="ev-sub">Closes {fmtDate(detail.registrationDeadline, false)}</span>}
                          {detail.capacity > 0 && <ProgressBar value={detail.registrationCount} max={detail.capacity} />}
                        </>
                      ) : 'No registration required'}
                    </dd>
                  </div>
                </dl>

                {detail.description && (
                  <section className="ev-detail-section">
                    <h3>About this event</h3>
                    <p className="ev-pre">{detail.description}</p>
                  </section>
                )}
                {detail.preparationInstructions && (
                  <section className="ev-detail-section">
                    <h3>Preparation</h3>
                    <p className="ev-pre">{detail.preparationInstructions}</p>
                  </section>
                )}
                {detail.participationNotes && (
                  <section className="ev-detail-section">
                    <h3>Participation notes</h3>
                    <p className="ev-pre">{detail.participationNotes}</p>
                  </section>
                )}
                {detail.canManage && detail.internalNotes && (
                  <section className="ev-internal">
                    <h3><Icon name="lock" size={14} /> Staff-only notes</h3>
                    <p className="ev-pre">{detail.internalNotes}</p>
                  </section>
                )}
                {detail.publishedAt && (
                  <p className="ev-publish-trail">
                    Published {formatDateTime(detail.publishedAt)}{detail.publishedByName ? ` by ${detail.publishedByName}` : ''}.
                    {detail.announcedAt && ` Initial announcement queued ${formatDateTime(detail.announcedAt)}${detail.lastNotificationCount ? ` for ${detail.lastNotificationCount} recipient${detail.lastNotificationCount === 1 ? '' : 's'}` : ''}.`}
                  </p>
                )}
                {detail.lastNotifiedAt && (
                  <p className="ev-publish-trail">
                    Notifications appear in EduOS. Email delivery follows each recipient&apos;s preferences and the school mailer.
                  </p>
                )}
              </div>
            )}

            {detailTab === 'participants' && detail.canManage && (
              <div className="ev-tab-panel" role="tabpanel">
                <ParticipantsPanel state={participants} onRetry={() => loadParticipants(detail)} />
              </div>
            )}
            {detailTab === 'activity' && detail.canManage && (
              <div className="ev-tab-panel" role="tabpanel">
                <ActivityPanel state={activity} onRetry={() => loadActivity(detail)} />
              </div>
            )}
          </article>
        )}
      </Modal>

      {/* Create / edit modal */}
      <Modal
        open={!!editor}
        onClose={requestCloseEditor}
        title={editor?.mode === 'create' ? 'Create event' : 'Edit event'}
        maxWidth={940}
        zIndex={1010}
        closeOnEsc={!editor?.previewOpen && !confirm}
        footer={editor ? (
          <div className="ev-modal-actions">
            <button
              type="button"
              className="btn btn-ghost"
              disabled={editor.saving}
              onClick={() => setEditor((prev) => ({ ...prev, previewOpen: true }))}
            >
              <Icon name="eye" size={15} /> Preview
            </button>
            <button type="button" className="btn btn-outline" onClick={requestCloseEditor} disabled={editor.saving}>Cancel</button>
            <span className="ev-modal-spacer" />
            {(editor.mode === 'create' || editor.originalStatus === 'draft') && (
              <button
                type="button"
                className="btn btn-outline"
                disabled={editor.saving}
                onClick={() => saveEditor(false)}
              >
                {editor.saving ? 'Saving…' : editor.mode === 'create' ? 'Save draft' : 'Save changes'}
              </button>
            )}
            <button
              type="button"
              className="btn btn-primary"
              disabled={editor.saving}
              onClick={() => saveEditor(editor.mode === 'edit' && editor.originalStatus === 'draft')}
            >
              {editor.saving ? 'Saving…' : editor.mode === 'create' ? 'Publish event' : editor.originalStatus === 'draft' ? 'Save & publish' : 'Save changes'}
            </button>
          </div>
        ) : null}
      >
        {editor && (
          <EventEditor
            editor={editor}
            meta={meta}
            onChange={updateEditor}
            onCover={uploadCover}
            coverUploading={coverUploading}
          />
        )}
      </Modal>

      <EventPreview
        open={!!editor?.previewOpen}
        form={editor?.form || blankForm(session)}
        meta={meta}
        onClose={() => setEditor((prev) => (prev ? { ...prev, previewOpen: false } : prev))}
      />

      {/* Confirmation */}
      <Modal
        open={!!confirm}
        onClose={() => { if (!confirm?.working) setConfirm(null); }}
        title={confirmCopy ? confirmCopy.title : ''}
        maxWidth={480}
        zIndex={1300}
        footer={confirmCopy ? (
          <div className="ev-modal-actions">
            <button type="button" className="btn btn-outline" disabled={confirm?.working} onClick={() => setConfirm(null)}>
              {confirm?.kind === 'discard' ? 'Keep editing' : 'Close'}
            </button>
            <span className="ev-modal-spacer" />
            <button
              type="button"
              className={`btn ${confirmCopy.danger ? 'ev-btn-danger' : 'btn-primary'}`}
              disabled={confirm?.working}
              onClick={confirmAction}
            >
              {confirm?.working ? 'Working…' : confirmCopy.confirmLabel}
            </button>
          </div>
        ) : null}
      >
        {confirmCopy && (
          <div className="ev-confirm">
            <p>{confirmCopy.text}</p>
            {confirm?.kind === 'cancel' && (
              <label className="ev-field">
                <span>Reason for cancellation <span className="ev-muted">(optional, shared with participants)</span></span>
                <textarea
                  rows={3}
                  value={confirm.reason || ''}
                  onChange={(e) => setConfirm((prev) => ({ ...prev, reason: e.target.value }))}
                  placeholder="e.g. Severe weather warning"
                  maxLength={500}
                />
              </label>
            )}
          </div>
        )}
      </Modal>

      {toast && (
        <div className={`ev-toast ev-toast-${toast.type}`} role={toast.type === 'error' ? 'alert' : 'status'} aria-live="polite">
          <Icon name={toast.type === 'error' ? 'alertTriangle' : 'checkCircle'} size={17} />
          <span>{toast.message}</span>
          <button type="button" className="ev-toast-close" aria-label="Dismiss" onClick={() => setToast(null)}><Icon name="x" size={13} /></button>
        </div>
      )}
    </div>
  );
}
