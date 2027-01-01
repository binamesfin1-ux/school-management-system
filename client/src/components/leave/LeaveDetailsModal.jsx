import { useState } from 'react';
import Modal from '../ui/Modal';
import Icon from '../Icon';
import LeaveStatusBadge from './LeaveStatusBadge';
import { assetUrl } from '../../api';
import {
  attendanceOutcome,
  dateRangeLabel,
  durationFor,
  formatDate,
  formatDateTime,
  isPdfFile,
  noteFor,
  reasonCategoryLabel,
  statusDescription,
  statusMeta,
  timelineFor,
  typeMeta
} from '../../pages/student/leaveUtils';

function AttachmentPreview({ src, fileName }) {
  const [failed, setFailed] = useState(false);
  if (failed) {
    return (
      <div className="lv-detail-attachment-error" role="status">
        <Icon name="alertCircle" size={18} />
        <p>The attachment could not be previewed. It may no longer be available.</p>
      </div>
    );
  }
  if (isPdfFile(fileName || src)) {
    return (
      <div className="lv-detail-pdf">
        <Icon name="file" size={28} />
        <div>
          <strong>{fileName || 'Supporting document'}</strong>
          <span>PDF document</span>
        </div>
      </div>
    );
  }
  return (
    <img
      src={src}
      alt={fileName ? `Attachment: ${fileName}` : 'Attachment for this request'}
      loading="lazy"
      onError={() => setFailed(true)}
    />
  );
}

function AttendanceOutcome({ request }) {
  const outcome = attendanceOutcome(request);
  if (!outcome) return null;
  const summary = request.attendanceSummary || {};
  const applied = Array.isArray(summary.appliedDates) ? summary.appliedDates : [];
  const conflicts = Array.isArray(summary.conflicts) ? summary.conflicts : [];
  const missing = Array.isArray(summary.missing) ? summary.missing : [];
  return (
    <section className={`lv-detail-outcome is-${outcome.tone}`} aria-labelledby="lv-detail-attendance">
      <h3 id="lv-detail-attendance">
        <Icon name={outcome.tone === 'success' ? 'checkCircle' : 'alertCircle'} size={16} />
        {outcome.label}
      </h3>
      <p>{outcome.detail}</p>
      {applied.length > 0 && (
        <p className="lv-detail-outcome-dates">
          <strong>Applied:</strong> {applied.map(formatDate).join(', ')}
        </p>
      )}
      {conflicts.length > 0 && (
        <p className="lv-detail-outcome-dates">
          <strong>Preserved:</strong> {conflicts.map((row) => `${formatDate(row.date)} (${row.previousStatus})`).join(', ')}
        </p>
      )}
      {missing.length > 0 && (
        <p className="lv-detail-outcome-dates">
          <strong>No record:</strong> {missing.map((row) => formatDate(row.date)).join(', ')}
        </p>
      )}
    </section>
  );
}

export default function LeaveDetailsModal({ request, onClose }) {
  if (!request) return null;
  const type = typeMeta(request);
  const status = statusMeta(request.status);
  const timeline = timelineFor(request);
  const note = noteFor(request);
  const category = reasonCategoryLabel(request.reasonCategory);
  const attachment = request.fileUrl ? assetUrl(request.fileUrl) : '';

  return (
    <Modal
      open
      onClose={onClose}
      maxWidth={680}
      zIndex={1100}
      label={`${type.label} request details`}
      title={
        <span className="lv-detail-title">
          <span className="lv-detail-title-icon"><Icon name={type.icon} size={18} /></span>
          <span>{type.label} request</span>
          <LeaveStatusBadge status={request.status} />
        </span>
      }
      footer={<button type="button" className="btn btn-primary" onClick={onClose}>Close</button>}
    >
      <div className="lv-detail">
        <div className="lv-detail-summary">
          <div>
            <span>Requested period</span>
            <strong>{dateRangeLabel(request)}</strong>
            {durationFor(request) && <small>{durationFor(request)}</small>}
          </div>
          <div>
            <span>Current status</span>
            <strong>{status.label}</strong>
            <small>{statusDescription(request)}</small>
          </div>
        </div>

        <dl className="lv-detail-grid">
          <div>
            <dt>Request type</dt>
            <dd>{type.label}</dd>
          </div>
          <div>
            <dt>Reason category</dt>
            <dd>{category || 'Not recorded'}</dd>
          </div>
          <div>
            <dt>Submitted</dt>
            <dd>{formatDateTime(request.createdAt) || '-'}</dd>
          </div>
          <div>
            <dt>Start date</dt>
            <dd>{formatDate(request.fromDate) || '-'}</dd>
          </div>
          <div>
            <dt>End date</dt>
            <dd>{formatDate(request.toDate) || '-'}</dd>
          </div>
          {request.submittedByStaffName && (
            <div>
              <dt>Submitted for you by</dt>
              <dd>{request.submittedByStaffName}</dd>
            </div>
          )}
          {request.approvedByName && (
            <div>
              <dt>Reviewed by</dt>
              <dd>{request.approvedByName}</dd>
            </div>
          )}
          {(request.reviewedAt || request.approvedAt) && (
            <div>
              <dt>Decision recorded</dt>
              <dd>{formatDateTime(request.reviewedAt || request.approvedAt)}</dd>
            </div>
          )}
        </dl>

        <section className="lv-detail-section" aria-labelledby="lv-detail-reason">
          <h3 id="lv-detail-reason">Explanation</h3>
          <p className="lv-detail-reason">{request.reason || 'No explanation was recorded.'}</p>
        </section>

        {note && (
          <section className={`lv-detail-note${note.tone === 'declined' ? ' is-declined' : ''}`} aria-labelledby="lv-detail-note">
            <h3 id="lv-detail-note">
              <Icon name="comment" size={15} />
              {note.label}
            </h3>
            <p>{note.text}</p>
          </section>
        )}

        <AttendanceOutcome request={request} />

        {attachment && (
          <section className="lv-detail-section" aria-labelledby="lv-detail-attachment">
            <h3 id="lv-detail-attachment">Attachment</h3>
            <div className="lv-detail-attachment">
              <AttachmentPreview key={request._id} src={attachment} fileName={request.fileName} />
              <a href={attachment} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                <Icon name="eye" size={14} /> Open document
              </a>
            </div>
          </section>
        )}

        <section className="lv-detail-section" aria-labelledby="lv-detail-timeline">
          <h3 id="lv-detail-timeline">Request activity</h3>
          {timeline.length ? (
            <ol className="lv-timeline">
              {timeline.map((event) => (
                <li key={event.key} className={`lv-timeline-item lv-timeline-${event.key} lv-timeline-${event.tone}`}>
                  <span className="lv-timeline-dot" aria-hidden="true" />
                  <div>
                    <strong>{event.label}</strong>
                    <time dateTime={event.at}>{formatDateTime(event.at)}</time>
                    {event.detail && <p>{event.detail}</p>}
                  </div>
                </li>
              ))}
            </ol>
          ) : (
            <p className="text-muted">No activity has been recorded yet.</p>
          )}
          {(request.status === 'pending' || request.status === 'pending_approval') && (
            <p className="lv-detail-waiting">
              <Icon name="clock" size={14} />
              {request.status === 'pending'
                ? 'Waiting for your parent to respond.'
                : 'This request is still open. A decision will appear here after a reviewer responds.'}
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}
