import { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import RowMenu from '../ui/RowMenu';
import { ErrorState } from '../ui/States';
import TransferStatusBadge from './TransferStatusBadge';
import TransferTimeline from './TransferTimeline';
import TransferWorkflow from './TransferWorkflow';
import {
  directionOf, fileSize, formatDate, formatDateTime, nextActionText, reasonText
} from './transferUtils';

const CATEGORY_LABEL = {
  'transfer-letter': 'Transfer letter',
  supporting: 'Supporting document',
  other: 'Other document'
};

function DetailSkeleton() {
  return (
    <div className="tf-detail-skeleton" aria-busy="true" aria-label="Loading transfer details">
      <span className="tf-skel tf-skel-title" />
      <span className="tf-skel tf-skel-line" />
      <span className="tf-skel tf-skel-block" />
      <span className="tf-skel tf-skel-block" />
      <span className="tf-skel tf-skel-line" />
    </div>
  );
}

export default function TransferDetailsDrawer({
  open, loading, error, data, onClose, onAction, onRetry,
  onUploadDocument, onDeleteDocument, onDownloadDocument,
  studentLinkBase = '/admin', busy = false, readOnly = false
}) {
  const [uploadCategory, setUploadCategory] = useState('supporting');
  const [uploadError, setUploadError] = useState('');
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef(null);

  const transfer = data?.transfer;
  // The server still reports the director's real permissions when a director
  // is inspecting the registrar workspace. Suppress every action locally so the
  // mirror view remains genuinely read-only.
  const permissions = readOnly ? {} : (data?.permissions || {});
  const side = data?.side || 'source';
  const schoolId = transfer ? (side === 'source' ? transfer.sourceSchoolId : transfer.destinationSchoolId) : '';
  const direction = transfer ? directionOf(transfer, schoolId) : 'outgoing';
  const schools = data?.schools || {};
  const student = data?.student;

  const actionButtons = [];
  if (permissions.canRelease) {
    actionButtons.push(
      <button key="release" type="button" className="btn btn-primary" onClick={() => onAction('release', transfer)} disabled={busy}>
        <Icon name="send" size={15} /> Release Student
      </button>
    );
  }
  if (permissions.canAccept) {
    actionButtons.push(
      <button key="accept" type="button" className="btn btn-primary" onClick={() => onAction('accept', transfer)} disabled={busy}>
        <Icon name="checkCircle" size={15} /> Accept Transfer
      </button>
    );
  }
  if (permissions.canProvideInfo && transfer?.status === 'info_requested') {
    actionButtons.push(
      <button key="info" type="button" className="btn btn-primary" onClick={() => onAction('respondInfo', transfer)} disabled={busy}>
        <Icon name="comment" size={15} /> Provide Information
      </button>
    );
  }
  if (permissions.canRetry) {
    actionButtons.push(
      <button key="retry" type="button" className="btn btn-primary" onClick={() => onAction('retry', transfer)} disabled={busy}>
        <Icon name="refresh" size={15} /> Retry Enrollment
      </button>
    );
  }

  const secondary = [];
  if (permissions.canReject) secondary.push({ label: 'Reject request', icon: 'x', danger: true, onClick: () => onAction('reject', transfer) });
  if (permissions.canDecline) secondary.push({ label: 'Decline transfer', icon: 'x', danger: true, onClick: () => onAction('decline', transfer) });
  if (permissions.canRequestInfo) secondary.push({ label: 'Request more information', icon: 'helpCircle', onClick: () => onAction('requestInfo', transfer) });
  if (permissions.canCancel) secondary.push({ label: 'Cancel transfer', icon: 'trash', danger: true, onClick: () => onAction('cancel', transfer) });

  const infoRequests = Array.isArray(transfer?.infoRequests) ? [...transfer.infoRequests].reverse() : [];

  const upload = async () => {
    const file = fileRef.current?.files?.[0];
    if (!file) {
      setUploadError('Choose a document first.');
      return;
    }
    setUploadError('');
    setUploading(true);
    try {
      await onUploadDocument?.(file, uploadCategory);
      if (fileRef.current) fileRef.current.value = '';
    } catch (err) {
      setUploadError(err.response?.data?.error || err.message || 'The document could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  const footer = transfer ? (
    <div className="tf-detail-footer">
      <div className="tf-detail-footer-actions">
        {actionButtons}
        {secondary.length > 0 && (
          <RowMenu items={secondary} label="More transfer actions" />
        )}
        {!actionButtons.length && secondary.length === 0 && (
          <span className="tf-muted">
            {readOnly ? 'Read-only oversight view. No actions are available here.' : 'No actions are available to you in this state.'}
          </span>
        )}
      </div>
      <button type="button" className="btn btn-ghost" onClick={onClose}>Close</button>
    </div>
  ) : null;

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={transfer?.reference || 'Transfer details'}
      placement="right"
      maxWidth={780}
      footer={footer}
      label="Transfer details"
    >
      {loading && <DetailSkeleton />}
      {!loading && error && (
        <ErrorState title="Transfer details could not be loaded" message={error} onRetry={onRetry} />
      )}
      {!loading && !error && transfer && (
        <div className="tf-detail">
          <div className="tf-detail-top">
            <div>
              <div className="tf-detail-kicker">
                <span className={`tf-direction tf-direction-${direction}`}>
                  <Icon name={direction === 'outgoing' ? 'send' : 'download'} size={12} />
                  {direction === 'outgoing' ? 'Outgoing transfer' : 'Incoming transfer'}
                </span>
                <span className="tf-muted">Created {formatDateTime(transfer.createdAt)}</span>
              </div>
              <h2>{transfer.studentName || student?.name || 'Student'}</h2>
              <div className="tf-detail-sub">
                <span>{transfer.studentId}</span>
                <span>{transfer.grade != null ? `Grade ${transfer.grade}` : 'Grade not recorded'}{transfer.section ? `, Section ${transfer.section}` : ''}</span>
                {transfer.stream && <span>{transfer.stream}</span>}
              </div>
            </div>
            <TransferStatusBadge status={transfer.status} />
          </div>

          <div className={`tf-next-action tf-next-action-${transfer.status}`}>
            <Icon name={transfer.status === 'failed' ? 'alertTriangle' : 'info'} size={16} />
            <span>{nextActionText(transfer, {
              isDirector: permissions.canRelease || permissions.canReject,
              isRegistrar: permissions.canAccept || permissions.canDecline || permissions.canRetry,
              schoolId
            })}</span>
          </div>

          <div className="tf-schools">
            <div className="tf-school-card">
              <span className="tf-school-card-label">Origin school</span>
              <strong>{schools.source?.name || transfer.sourceSchoolName || '—'}</strong>
              <span className="tf-muted">
                {schools.source?.code || 'No code'}
                {schools.source?.region ? ` · ${schools.source.region}` : ''}
              </span>
            </div>
            <span className="tf-school-arrow" aria-hidden="true"><Icon name="chevronRight" size={18} /></span>
            <div className="tf-school-card">
              <span className="tf-school-card-label">Destination school</span>
              <strong>{schools.destination?.name || transfer.destinationSchoolName || '—'}</strong>
              <span className="tf-muted">
                {schools.destination?.code || 'No code'}
                {schools.destination?.region ? ` · ${schools.destination.region}` : ''}
              </span>
            </div>
          </div>

          <section className="tf-detail-section" aria-labelledby="tf-detail-transfer-info">
            <h3 id="tf-detail-transfer-info">Transfer details</h3>
            <dl className="tf-detail-grid">
              <div><dt>Reference</dt><dd>{transfer.reference || '—'}</dd></div>
              <div><dt>Reason</dt><dd>{reasonText(transfer)}</dd></div>
              <div><dt>Requested by</dt><dd>{transfer.requestedByName || '—'}<span className="tf-muted"> · {transfer.requestedByRole || 'staff'}</span></dd></div>
              <div><dt>Requested at</dt><dd>{formatDateTime(transfer.createdAt)}</dd></div>
              <div><dt>Effective date</dt><dd>{formatDate(transfer.effectiveDate)}</dd></div>
              <div><dt>Workflow entry</dt><dd>{transfer.entryPath === 'director' ? 'Director release on submission' : 'Registrar request'}</dd></div>
              <div><dt>Academic year</dt><dd>{transfer.academicYear || '—'}</dd></div>
              <div><dt>Last updated</dt><dd>{formatDateTime(transfer.updatedAt || transfer.createdAt)}</dd></div>
            </dl>
            {transfer.notes && (
              <div className="tf-note-block">
                <span>Administrative notes</span>
                <p>{transfer.notes}</p>
              </div>
            )}
          </section>

          <section className="tf-detail-section" aria-labelledby="tf-detail-workflow">
            <h3 id="tf-detail-workflow">Workflow progress</h3>
            <TransferWorkflow status={transfer.status} transfer={transfer} title={`Workflow for ${transfer.reference || 'this transfer'}`} />
          </section>

          <section className="tf-detail-section" aria-labelledby="tf-detail-decisions">
            <h3 id="tf-detail-decisions">Decisions</h3>
            <div className="tf-decision-list">
              <div className={`tf-decision${transfer.decidedAt ? ' tf-decision-set' : ''}`}>
                <span className="tf-decision-icon"><Icon name={transfer.status === 'rejected' ? 'x' : 'send'} size={15} /></span>
                <div>
                  <strong>Origin school decision</strong>
                  {transfer.decidedAt ? (
                    <>
                      <p>
                        {transfer.status === 'rejected' ? 'Rejected' : 'Released'} by {transfer.decidedByName || 'the director'}
                        {' · '}{formatDateTime(transfer.decidedAt)}
                      </p>
                      {transfer.decisionNotes && <p className="tf-muted">{transfer.decisionNotes}</p>}
                    </>
                  ) : (
                    <p className="tf-muted">Not decided yet. {transfer.status === 'pending' ? 'Awaiting the director.' : ''}</p>
                  )}
                </div>
              </div>

              <div className={`tf-decision${transfer.acceptedAt ? ' tf-decision-set' : ''}`}>
                <span className="tf-decision-icon"><Icon name={transfer.status === 'declined' ? 'x' : 'checkCircle'} size={15} /></span>
                <div>
                  <strong>Receiving school decision</strong>
                  {transfer.acceptedAt ? (
                    <>
                      <p>
                        {transfer.status === 'approved' ? 'Accepted' : transfer.status === 'failed' ? 'Acceptance attempted' : transfer.status === 'declined' ? 'Declined' : 'Recorded'}
                        {' by '}{transfer.acceptedByName || 'the receiving registrar'}
                        {' · '}{formatDateTime(transfer.acceptedAt)}
                      </p>
                      {transfer.acceptNotes && <p className="tf-muted">{transfer.acceptNotes}</p>}
                    </>
                  ) : (
                    <p className="tf-muted">Not decided yet.</p>
                  )}
                </div>
              </div>

              {transfer.cancelledAt && (
                <div className="tf-decision tf-decision-set">
                  <span className="tf-decision-icon"><Icon name="x" size={15} /></span>
                  <div>
                    <strong>Cancelled</strong>
                    <p>{transfer.cancelledByName || 'The sending school'} · {formatDateTime(transfer.cancelledAt)}</p>
                    {transfer.cancelReason && <p className="tf-muted">{transfer.cancelReason}</p>}
                  </div>
                </div>
              )}

              {transfer.processingError && (
                <div className="tf-decision tf-decision-error">
                  <span className="tf-decision-icon"><Icon name="alertTriangle" size={15} /></span>
                  <div>
                    <strong>Enrollment processing error</strong>
                    <p>{transfer.processingError}</p>
                    {transfer.status === 'failed' && (
                      <p className="tf-muted">
                        The transfer was not marked complete. Check the student’s current record, resolve the cause, then retry. A retry finishes any remaining steps safely.
                      </p>
                    )}
                  </div>
                </div>
              )}
            </div>

            {infoRequests.length > 0 && (
              <div className="tf-info-requests">
                <h4>Information requests</h4>
                {infoRequests.map((request, index) => (
                  <div key={request._id || index} className="tf-info-request">
                    <p><strong>{request.requestedByName || 'Receiving school'}</strong> asked · {formatDateTime(request.requestedAt)}</p>
                    <p>{request.note}</p>
                    {request.respondedAt ? (
                      <div className="tf-info-response">
                        <p><strong>{request.respondedByName || 'Sending school'}</strong> answered · {formatDateTime(request.respondedAt)}</p>
                        <p>{request.response}</p>
                      </div>
                    ) : <p className="tf-muted">Awaiting a response.</p>}
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="tf-detail-section" aria-labelledby="tf-detail-timeline">
            <h3 id="tf-detail-timeline">Timeline and audit history</h3>
            <TransferTimeline events={data.timeline || []} />
          </section>

          <section className="tf-detail-section" aria-labelledby="tf-detail-documents">
            <h3 id="tf-detail-documents">Supporting documents</h3>
            {!transfer.documents?.length ? (
              <p className="tf-muted">No documents are attached to this transfer.</p>
            ) : (
              <ul className="tf-document-list">
                {transfer.documents.map((doc) => (
                  <li key={doc._id}>
                    <span className="tf-document-icon"><Icon name="fileText" size={17} /></span>
                    <span className="tf-document-copy">
                      <span className="tf-document-name">{doc.fileName}</span>
                      <span className="tf-muted">
                        {CATEGORY_LABEL[doc.category] || doc.category} · {fileSize(doc.sizeBytes)} · {formatDate(doc.uploadedAt)} by {doc.uploadedByName || 'staff'}
                      </span>
                    </span>
                    <button type="button" className="tf-icon-btn" onClick={() => onDownloadDocument?.(doc)} aria-label={`Download ${doc.fileName}`} title="Download">
                      <Icon name="download" size={15} />
                    </button>
                    {!readOnly && (doc.canDelete ?? permissions.canDeleteDocuments) && (
                      <button type="button" className="tf-icon-btn tf-icon-btn-danger" onClick={() => onDeleteDocument?.(doc)} aria-label={`Remove ${doc.fileName}`} title="Remove">
                        <Icon name="trash" size={15} />
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}

            {permissions.canUploadDocuments && (
              <div className="tf-document-upload">
                <div className="tf-field">
                  <label htmlFor="tf-doc-category">Document category</label>
                  <select id="tf-doc-category" value={uploadCategory} onChange={(event) => setUploadCategory(event.target.value)}>
                    <option value="supporting">Supporting document</option>
                    <option value="transfer-letter">Transfer letter</option>
                    <option value="other">Other document</option>
                  </select>
                </div>
                <div className="tf-document-upload-row">
                  <input ref={fileRef} type="file" aria-label="Choose transfer document" accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx" />
                  <button type="button" className="btn btn-outline btn-sm" onClick={upload} disabled={uploading}>
                    <Icon name="upload" size={14} /> {uploading ? 'Uploading…' : 'Upload'}
                  </button>
                </div>
                <span className="tf-field-hint">PDF, image or Word document · up to 10 MB.</span>
                {uploadError && <div className="tf-inline-error" role="alert">{uploadError}</div>}
              </div>
            )}
          </section>

          <div className="tf-detail-links">
            {student && (
              <Link
                className="btn btn-outline btn-sm"
                to={`${studentLinkBase}/students?search=${encodeURIComponent(student.studentId)}`}
              >
                <Icon name="users" size={14} /> Find in student directory
              </Link>
            )}
            <span className="tf-muted">Decisions are append-only. Earlier events cannot be edited from this view.</span>
          </div>
        </div>
      )}
    </Modal>
  );
}
