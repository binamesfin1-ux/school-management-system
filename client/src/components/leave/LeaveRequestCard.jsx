import Icon from '../Icon';
import LeaveStatusBadge from './LeaveStatusBadge';
import {
  attendanceOutcome,
  dateRangeLabel,
  durationFor,
  formatDate,
  noteFor,
  reasonCategoryLabel,
  statusDescription,
  statusMeta,
  typeMeta
} from '../../pages/student/leaveUtils';

export default function LeaveRequestCard({ request, onOpen }) {
  const type = typeMeta(request);
  const status = statusMeta(request.status);
  const note = noteFor(request);
  const outcome = attendanceOutcome(request);
  const category = reasonCategoryLabel(request.reasonCategory);
  const hasAttachment = Boolean(request.fileUrl);

  return (
    <article className={`lv-request lv-request-${status.tone}`}>
      <div className="lv-request-top">
        <div className="lv-request-identity">
          <span className="lv-request-icon" aria-hidden="true"><Icon name={type.icon} size={20} /></span>
          <div className="lv-request-heading">
            <h3>{type.label}</h3>
            <p>{dateRangeLabel(request)}{durationFor(request) ? ` - ${durationFor(request)}` : ''}</p>
          </div>
        </div>
        <LeaveStatusBadge status={request.status} />
      </div>

      <div className="lv-request-meta">
        <span><Icon name="clock" size={13} /> Submitted {formatDate(request.createdAt)}</span>
        {category && <span className="lv-category-chip"><Icon name="tag" size={13} /> {category}</span>}
        {hasAttachment && <span><Icon name="file" size={13} /> Attachment included</span>}
        {request.approvedByName && request.status !== 'pending_approval' && (
          <span><Icon name="user" size={13} /> Reviewed by {request.approvedByName}</span>
        )}
      </div>

      {request.reason && <p className="lv-request-reason">{request.reason}</p>}

      {note && (
        <div className={`lv-request-note${note.tone === 'declined' ? ' is-declined' : ''}`}>
          <Icon name="comment" size={15} />
          <div>
            <strong>{note.label}</strong>
            <p>{note.text}</p>
          </div>
        </div>
      )}

      {outcome && (
        <div className={`lv-attendance-outcome is-${outcome.tone}`}>
          <Icon name={outcome.tone === 'success' ? 'checkCircle' : 'alertCircle'} size={15} />
          <div>
            <strong>{outcome.label}</strong>
            <p>{outcome.detail}</p>
          </div>
        </div>
      )}

      <div className="lv-request-footer">
        <span className="lv-request-status-copy">{statusDescription(request)}</span>
        <button
          type="button"
          className="lv-card-action"
          onClick={() => onOpen(request)}
          aria-label={`View details for this ${type.label.toLowerCase()} request`}
        >
          View details
          <Icon name="chevronRight" size={14} />
        </button>
      </div>
    </article>
  );
}
