import { useCallback, useEffect, useMemo, useState } from 'react';
import api, { assetUrl } from '../../api';
import Icon from '../../components/Icon';
import Modal from '../../components/ui/Modal';
import '../pages.css';
import './calendar.css';

const RANGES = [
  { key: 'upcoming', label: 'Upcoming' },
  { key: 'week', label: 'This week' },
  { key: 'month', label: 'This month' },
  { key: 'past', label: 'Past 30 days' }
];

function pad(value) {
  return String(value).padStart(2, '0');
}

function parseDay(value) {
  if (!value) return null;
  const [year, month, day] = String(value).split('-').map(Number);
  if (!year || !month || !day) return null;
  return new Date(year, month - 1, day);
}

function ymd(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function addDays(date, days) {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  next.setDate(next.getDate() + days);
  return next;
}

function rangeParams(key) {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (key === 'week') return { from: ymd(today), to: ymd(addDays(today, 7)) };
  if (key === 'month') return { from: ymd(today), to: ymd(new Date(today.getFullYear(), today.getMonth() + 1, 0)) };
  if (key === 'past') return { from: ymd(addDays(today, -30)), to: ymd(addDays(today, -1)) };
  return {};
}

function formatDate(value, options) {
  const date = parseDay(value);
  if (!date) return value || '';
  return date.toLocaleDateString(undefined, options || { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
}

function isMultiDay(event) {
  return Boolean(event.endDate && event.endDate !== event.date);
}

function durationDays(event) {
  const start = parseDay(event.date);
  const end = parseDay(event.endDate);
  if (!start || !end) return 1;
  return Math.max(1, Math.round((end - start) / 86400000) + 1);
}

function formatWhen(event) {
  if (isMultiDay(event)) return `${formatDate(event.date)} – ${formatDate(event.endDate)}`;
  return formatDate(event.date);
}

function formatTime(event) {
  if (event.allDay) return 'All day';
  if (!event.time) return 'Time to be announced';
  if (event.endTime && !isMultiDay(event)) return `${event.time} – ${event.endTime}`;
  return event.time;
}

function timingLabel(event) {
  if (event.state === 'cancelled') return 'Cancelled';
  if (event.state === 'ongoing') return 'Happening now';
  if (event.state === 'completed') return 'Ended';
  if (event.isToday) return 'Today';
  const start = parseDay(event.date);
  if (!start) return '';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const days = Math.round((start - today) / 86400000);
  if (days === 1) return 'Tomorrow';
  if (days > 1 && days <= 14) return `In ${days} days`;
  return '';
}

function registrationStatus(event) {
  if (!event.registrationEnabled) return '';
  if (event.registration?.status === 'registered') return 'registered';
  if (event.state === 'completed') return 'ended';
  if (event.capacity > 0 && (event.registrationCount || 0) >= event.capacity) return 'full';
  if (event.registrationOpen) return 'open';
  return 'closed';
}

function registrationSummary(event) {
  if (!event.registrationEnabled) return '';
  if (event.capacity > 0) {
    return `${event.registrationCount || 0} of ${event.capacity} ${event.capacity === 1 ? 'place' : 'places'} filled`;
  }
  if (event.registrationCount > 0) {
    return `${event.registrationCount} ${event.registrationCount === 1 ? 'person' : 'people'} registered`;
  }
  return 'No capacity limit';
}

function capacityPercent(event) {
  if (!event.capacity) return 0;
  return Math.min(100, Math.round(((event.registrationCount || 0) / event.capacity) * 100));
}

function errorText(err, fallback) {
  return err?.response?.data?.error || err?.message || fallback;
}

function StateBadge({ event }) {
  const timing = timingLabel(event);
  if (!timing) return null;
  const tone = event.state === 'cancelled'
    ? 'cancelled'
    : event.state === 'ongoing' || event.isToday
      ? 'live'
      : event.state === 'completed'
        ? 'muted'
        : 'soon';
  return <span className={`sc-when sc-when-${tone}`}>{timing}</span>;
}

function RegistrationButton({ event, busy, onToggle, size = 'sm' }) {
  const status = registrationStatus(event);
  if (!event.registrationEnabled) return null;
  const className = `btn btn-${size} ${status === 'registered' ? 'btn-outline sc-danger' : status === 'open' ? 'btn-primary' : 'btn-outline'}`;
  if (event.state === 'completed' || event.state === 'cancelled') {
    return (
      <button type="button" className={className} disabled>
        {event.state === 'cancelled' ? 'Event cancelled' : 'Event ended'}
      </button>
    );
  }
  if (status === 'registered') {
    return (
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={(clickEvent) => { clickEvent.stopPropagation(); onToggle(event); }}
      >
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : 'Cancel registration'}
      </button>
    );
  }
  if (status === 'open') {
    return (
      <button
        type="button"
        className={className}
        disabled={busy}
        onClick={(clickEvent) => { clickEvent.stopPropagation(); onToggle(event); }}
      >
        {busy ? <span className="spinner spinner-sm" aria-hidden="true" /> : 'Register'}
      </button>
    );
  }
  const label = status === 'full' ? 'Event full' : status === 'ended' ? 'Event ended' : 'Registration closed';
  return <button type="button" className={className} disabled>{label}</button>;
}

function EventCard({ event, busy, onOpen, onToggle }) {
  const status = registrationStatus(event);
  return (
    <article className={`sc-card${event.state === 'cancelled' ? ' is-cancelled' : ''}`}>
      {event.coverImage && (
        <img className="sc-cover" src={assetUrl(event.coverImage)} alt="" loading="lazy" />
      )}
      <div className="sc-card-body">
        <div className="sc-date" aria-hidden="true">
          <span className="sc-date-day">{parseDay(event.date)?.getDate()}</span>
          <span className="sc-date-month">
            {parseDay(event.date)?.toLocaleDateString(undefined, { month: 'short' })}
          </span>
          {isMultiDay(event) && <span className="sc-date-days">{durationDays(event)} days</span>}
        </div>
        <div className="sc-card-copy">
          <div className="sc-badges">
            <StateBadge event={event} />
            <span className={`sc-tag sc-tone-${event.categoryTone || 'slate'}`}>{event.categoryLabel}</span>
            {status === 'registered' && (
              <span className="sc-registered"><Icon name="checkCircle" size={12} /> Registered</span>
            )}
          </div>
          <button type="button" className="sc-title" onClick={() => onOpen(event)}>
            {event.title}
          </button>
          {event.summary && <p className="sc-summary">{event.summary}</p>}
          <div className="sc-meta">
            <span><Icon name="calendar" size={13} /> {formatWhen(event)}</span>
            <span><Icon name="clock" size={13} /> {formatTime(event)}</span>
            {event.location && (
              <span><Icon name={event.locationType === 'online' ? 'video' : 'pin'} size={13} /> {event.location}</span>
            )}
          </div>
        </div>
      </div>
      <footer className="sc-card-footer">
        <div className="sc-capacity">
          {event.registrationEnabled ? (
            <>
              <span>{registrationSummary(event)}</span>
              {event.capacity > 0 && (
                <span className="sc-progress" aria-hidden="true">
                  <span style={{ width: `${capacityPercent(event)}%` }} />
                </span>
              )}
            </>
          ) : (
            <span className="sc-muted">No registration required</span>
          )}
        </div>
        <div className="sc-card-actions">
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => onOpen(event)}>
            Details <Icon name="chevronRight" size={13} />
          </button>
          <RegistrationButton event={event} busy={busy} onToggle={onToggle} />
        </div>
      </footer>
    </article>
  );
}

export default function Calendar() {
  const [events, setEvents] = useState([]);
  const [categories, setCategories] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [range, setRange] = useState('upcoming');
  const [category, setCategory] = useState('');
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState('');
  const [busyId, setBusyId] = useState('');
  const [toast, setToast] = useState(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const res = await api.get('/features/events/upcoming', {
        params: { limit: 100, ...rangeParams(range) }
      });
      setEvents(res.data.events || []);
      setCategories(res.data.categories || []);
    } catch (err) {
      setError(errorText(err, 'Could not load your calendar.'));
    } finally {
      setLoading(false);
    }
  }, [range]);

  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!toast) return undefined;
    const timer = setTimeout(() => setToast(null), 5200);
    return () => clearTimeout(timer);
  }, [toast]);

  const categoryOptions = useMemo(() => {
    const known = new Map(categories.map((item) => [item.key, item]));
    for (const event of events) {
      if (!known.has(event.category)) {
        known.set(event.category, { key: event.category, label: event.categoryLabel, tone: event.categoryTone });
      }
    }
    return Array.from(known.values());
  }, [categories, events]);

  const visibleEvents = useMemo(() => {
    const list = category ? events.filter((event) => event.category === category) : events.slice();
    if (range === 'past') {
      list.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
    }
    return list;
  }, [events, category, range]);

  function updateEvent(updated) {
    if (!updated) return;
    setEvents((prev) => prev.map((event) => (event._id === updated._id ? updated : event)));
    setDetail((prev) => (prev && prev._id === updated._id ? updated : prev));
  }

  async function openDetail(event) {
    setDetail(event);
    setDetailError('');
    setDetailLoading(true);
    try {
      const res = await api.get(`/features/events/upcoming/${event._id}`);
      setDetail(res.data.event);
    } catch (err) {
      setDetailError(errorText(err, 'Could not load the latest details for this event.'));
    } finally {
      setDetailLoading(false);
    }
  }

  async function toggleRegistration(event) {
    if (busyId) return;
    const registered = registrationStatus(event) === 'registered';
    if (registered && !window.confirm(`Cancel your registration for “${event.title}”?`)) return;
    setBusyId(event._id);
    try {
      if (registered) {
        const res = await api.delete(`/features/events/${event._id}/register`);
        updateEvent({
          ...event,
          registration: res.data.registration,
          registrationCount: Math.max(0, (event.registrationCount || 1) - 1)
        });
        setToast({ kind: 'success', message: 'Your registration was cancelled.' });
      } else {
        const res = await api.post(`/features/events/${event._id}/register`);
        updateEvent(res.data.event);
        setToast({ kind: 'success', message: 'You are registered for this event.' });
      }
    } catch (err) {
      setToast({ kind: 'error', message: errorText(err, 'Could not update your registration.') });
    } finally {
      setBusyId('');
    }
  }

  const filtered = Boolean(category);
  const emptyTitle = filtered
    ? 'No events in this category.'
    : range === 'past'
      ? 'No events in the last 30 days.'
      : 'No events on your calendar yet.';
  const emptyHint = filtered
    ? 'Choose another category or clear the filter to see everything published for you.'
    : range === 'past'
      ? 'Try another date range to see events that are coming up.'
      : 'When your school publishes an activity for you, it will appear here with its full details and any registration instructions.';

  return (
    <div className="page fade-in sc-page">
      <header className="sc-hero">
        <div className="sc-hero-copy">
          <span className="sc-eyebrow"><Icon name="calendar" size={13} /> Student calendar</span>
          <h2 className="sc-title">School calendar</h2>
          <p className="sc-subtitle">
            Everything your school has published for you, including multi-day activities and events that need registration.
          </p>
        </div>
        <button type="button" className="btn btn-outline btn-sm" onClick={load} disabled={loading}>
          <Icon name="refresh" size={14} /> Refresh
        </button>
      </header>

      <div className="sc-toolbar">
        <div className="sc-ranges" role="group" aria-label="Date range">
          {RANGES.map((item) => (
            <button
              key={item.key}
              type="button"
              className={range === item.key ? 'is-active' : ''}
              aria-pressed={range === item.key}
              onClick={() => { setRange(item.key); setCategory(''); }}
            >
              {item.label}
            </button>
          ))}
        </div>
        <label className="sc-select">
          <span>Category</span>
          <select value={category} onChange={(event) => setCategory(event.target.value)}>
            <option value="">All categories</option>
            {categoryOptions.map((item) => (
              <option key={item.key} value={item.key}>{item.label}</option>
            ))}
          </select>
        </label>
      </div>

      {filtered && (
        <div className="sc-chips">
          <button type="button" className="sc-chip" onClick={() => setCategory('')}>
            {categoryOptions.find((item) => item.key === category)?.label || category}
            <Icon name="x" size={12} /> Clear category
          </button>
        </div>
      )}

      {loading ? (
        <div className="sc-grid" aria-busy="true" aria-label="Loading events">
          {[0, 1, 2, 3].map((item) => (
            <div className="sc-skeleton" key={item}>
              <span className="sc-skel sc-skel-date" />
              <div className="sc-skel-copy">
                <span className="sc-skel sc-skel-short" />
                <span className="sc-skel sc-skel-title" />
                <span className="sc-skel sc-skel-line" />
                <span className="sc-skel sc-skel-line" />
              </div>
            </div>
          ))}
        </div>
      ) : error ? (
        <div className="sc-state sc-state-error" role="alert">
          <span className="sc-state-icon"><Icon name="alertTriangle" size={24} /></span>
          <h3>Could not load your calendar.</h3>
          <p>{error}</p>
          <button type="button" className="btn btn-primary" onClick={load}>Try again</button>
        </div>
      ) : visibleEvents.length === 0 ? (
        <div className="sc-state">
          <span className="sc-state-icon"><Icon name="calendar" size={25} /></span>
          <h3>{emptyTitle}</h3>
          <p>{emptyHint}</p>
          {filtered && (
            <button type="button" className="btn btn-outline" onClick={() => setCategory('')}>Clear category</button>
          )}
        </div>
      ) : (
        <>
          <div className="sc-result-line">
            <span>
              {visibleEvents.length} {visibleEvents.length === 1 ? 'event' : 'events'}
              {category ? ' in this category' : ''}
            </span>
            <span>All times shown in your local timezone.</span>
          </div>
          <div className="sc-grid">
            {visibleEvents.map((event) => (
              <EventCard
                key={event._id}
                event={event}
                busy={busyId === event._id}
                onOpen={openDetail}
                onToggle={toggleRegistration}
              />
            ))}
          </div>
        </>
      )}

      <Modal
        open={Boolean(detail)}
        onClose={() => { if (!busyId) setDetail(null); }}
        title={detail?.title || 'Event details'}
        placement="right"
        maxWidth={580}
        zIndex={1100}
        footer={detail ? (
          <div className="sc-modal-actions">
            <button type="button" className="btn btn-outline" onClick={() => setDetail(null)} disabled={Boolean(busyId)}>
              Close
            </button>
            <span className="sc-spacer" />
            <RegistrationButton event={detail} busy={busyId === detail._id} onToggle={toggleRegistration} />
          </div>
        ) : null}
      >
        {detail && (
          <div className="sc-detail">
            {detail.coverImage && (
              <div className="sc-detail-cover">
                <img src={assetUrl(detail.coverImage)} alt="" />
              </div>
            )}

            {detailLoading && (
              <div className="sc-inline-note"><span className="spinner spinner-sm" /> Loading the latest details…</div>
            )}
            {detailError && (
              <div className="sc-inline-error" role="alert">
                <Icon name="alertTriangle" size={15} />
                <span>{detailError}</span>
                <button type="button" className="btn btn-sm btn-outline" onClick={() => openDetail(detail)}>Try again</button>
              </div>
            )}

            <div className="sc-detail-head">
              <div className="sc-badges">
                <StateBadge event={detail} />
                <span className={`sc-tag sc-tone-${detail.categoryTone || 'slate'}`}>{detail.categoryLabel}</span>
                {registrationStatus(detail) === 'registered' && (
                  <span className="sc-registered"><Icon name="checkCircle" size={12} /> Registered</span>
                )}
              </div>
              <h3>{detail.title}</h3>
              {detail.summary && <p>{detail.summary}</p>}
            </div>

            {detail.state === 'cancelled' && (
              <div className="sc-cancelled">
                <Icon name="alertTriangle" size={18} />
                <div>
                  <strong>This event was cancelled.</strong>
                  {detail.cancellationReason && <p>{detail.cancellationReason}</p>}
                </div>
              </div>
            )}

            <dl className="sc-facts">
              <div>
                <dt><Icon name="calendar" size={13} /> Date</dt>
                <dd>{formatWhen(detail)}</dd>
              </div>
              <div>
                <dt><Icon name="clock" size={13} /> Time</dt>
                <dd>{formatTime(detail)}</dd>
              </div>
              <div>
                <dt><Icon name={detail.locationType === 'online' ? 'video' : 'pin'} size={13} /> Location</dt>
                <dd>
                  {detail.location || 'Not specified'}
                  {detail.onlineUrl && (
                    <a href={detail.onlineUrl} target="_blank" rel="noopener noreferrer">Join online</a>
                  )}
                </dd>
              </div>
              <div>
                <dt><Icon name="users" size={13} /> Audience</dt>
                <dd>{detail.audienceLabel}</dd>
              </div>
              {(detail.organizerName || detail.contactPerson) && (
                <div>
                  <dt><Icon name="user" size={13} /> Organizer</dt>
                  <dd>
                    {detail.organizerName || detail.contactPerson}
                    {detail.organizerName && detail.contactPerson && <span className="sc-muted">{detail.contactPerson}</span>}
                  </dd>
                </div>
              )}
              {(detail.contactEmail || detail.contactPhone) && (
                <div>
                  <dt><Icon name="mail" size={13} /> Contact</dt>
                  <dd>
                    {detail.contactEmail && <a href={`mailto:${detail.contactEmail}`}>{detail.contactEmail}</a>}
                    {detail.contactPhone && <a href={`tel:${detail.contactPhone}`}>{detail.contactPhone}</a>}
                  </dd>
                </div>
              )}
            </dl>

            {detail.description && (
              <section className="sc-section">
                <h4>About this event</h4>
                <p className="sc-pre">{detail.description}</p>
              </section>
            )}

            {detail.preparationInstructions && (
              <section className="sc-section">
                <h4>What to prepare</h4>
                <p className="sc-pre">{detail.preparationInstructions}</p>
              </section>
            )}

            {detail.participationNotes && (
              <section className="sc-section">
                <h4>Participation notes</h4>
                <p className="sc-pre">{detail.participationNotes}</p>
              </section>
            )}

            {detail.registrationEnabled && (
              <section className="sc-reg-panel">
                <div>
                  <h4>Registration</h4>
                  <p>{registrationSummary(detail)}</p>
                  {detail.registrationDeadline && (
                    <p className="sc-muted">
                      Register by {formatDate(detail.registrationDeadline, { day: 'numeric', month: 'short', year: 'numeric' })}.
                    </p>
                  )}
                  {registrationStatus(detail) === 'registered' && detail.registration?.registeredAt && (
                    <p className="sc-muted">
                      Registered {new Date(detail.registration.registeredAt).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' })}.
                    </p>
                  )}
                </div>
                {detail.capacity > 0 && (
                  <span className="sc-progress sc-progress-wide" aria-hidden="true">
                    <span style={{ width: `${capacityPercent(detail)}%` }} />
                  </span>
                )}
                <RegistrationButton
                  event={detail}
                  busy={busyId === detail._id}
                  onToggle={toggleRegistration}
                />
              </section>
            )}
          </div>
        )}
      </Modal>

      {toast && (
        <div className={`sc-toast sc-toast-${toast.kind}`} role={toast.kind === 'error' ? 'alert' : 'status'}>
          <Icon name={toast.kind === 'error' ? 'alertTriangle' : 'checkCircle'} size={16} />
          <span>{toast.message}</span>
          <button type="button" className="sc-toast-close" onClick={() => setToast(null)} aria-label="Dismiss message">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
