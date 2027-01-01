import Icon from '../Icon';
import { formatDateTime, statusMeta } from './transferUtils';

const EVENT_META = {
  created: { icon: 'plus', label: 'Request created', tone: 'neutral' },
  submitted: { icon: 'send', label: 'Submitted for director review', tone: 'amber' },
  released: { icon: 'send', label: 'Student released', tone: 'blue' },
  rejected: { icon: 'x', label: 'Request rejected', tone: 'red' },
  declined: { icon: 'x', label: 'Transfer declined', tone: 'red' },
  info_requested: { icon: 'helpCircle', label: 'Information requested', tone: 'violet' },
  info_provided: { icon: 'comment', label: 'Information provided', tone: 'blue' },
  completed: { icon: 'checkCircle', label: 'Enrollment completed', tone: 'green' },
  cancelled: { icon: 'x', label: 'Request cancelled', tone: 'slate' },
  failed: { icon: 'alertTriangle', label: 'Processing failed', tone: 'danger' },
  retried: { icon: 'refresh', label: 'Enrollment retry started', tone: 'amber' },
  document_uploaded: { icon: 'upload', label: 'Document uploaded', tone: 'neutral' },
  document_removed: { icon: 'trash', label: 'Document removed', tone: 'slate' }
};

const ROLE_LABEL = {
  admin: 'Director',
  director: 'Director',
  registrar: 'Registrar',
  system: 'System'
};

export default function TransferTimeline({ events = [] }) {
  if (!events.length) {
    return (
      <div className="tf-timeline-empty">
        <Icon name="history" size={20} />
        <p>No workflow events have been recorded for this transfer yet.</p>
      </div>
    );
  }

  return (
    <ol className="tf-timeline">
      {events.map((event, index) => {
        const meta = EVENT_META[event.type] || {
          icon: 'activity',
          label: event.type ? event.type.replace(/_/g, ' ') : 'Event',
          tone: 'neutral'
        };
        const latest = index === events.length - 1;
        return (
          <li key={`${event.type}-${event.at}-${index}`} className={`tf-timeline-item tf-timeline-${meta.tone}`}>
            <span className="tf-timeline-marker" aria-hidden="true"><Icon name={meta.icon} size={14} /></span>
            <div className="tf-timeline-body">
              <div className="tf-timeline-head">
                <strong>{meta.label}</strong>
                {latest && <span className="tf-timeline-latest">Latest</span>}
                <time dateTime={event.at}>{formatDateTime(event.at)}</time>
              </div>
              <div className="tf-timeline-meta">
                {event.byName && <span>{event.byName}</span>}
                {event.byRole && <span>{ROLE_LABEL[event.byRole] || event.byRole}</span>}
                {event.schoolName && <span>{event.schoolName}</span>}
              </div>
              {event.fromStatus || event.toStatus ? (
                <div className="tf-timeline-transition">
                  {event.fromStatus && <span>{statusMeta(event.fromStatus).label}</span>}
                  {event.fromStatus && event.toStatus && <Icon name="chevronRight" size={12} />}
                  {event.toStatus && <span>{statusMeta(event.toStatus).label}</span>}
                </div>
              ) : null}
              {event.note && <p className="tf-timeline-note">{event.note}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
