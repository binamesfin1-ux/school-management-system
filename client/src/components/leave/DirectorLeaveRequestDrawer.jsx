import { useEffect, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import {
  DIRECTOR_TYPE_META,
  dateRangeLabel,
  formatDate,
  formatDateTime,
  parseDateOnly,
  statusMeta,
  typeMeta
} from '../../utils/directorLeave';

const STAFF_REQUEST_TYPES = ['leave', 'reason', 'sick_card'];
const MAX_SICK_CARD_MB = 5;
const MAX_REASON_LENGTH = 2000;

function StatusBadge({ status }) {
  const meta = statusMeta(status);
  return <span className={`da-badge da-badge-${meta.tone}`}>{meta.label}</span>;
}

export default function DirectorLeaveRequestDrawer({ open, onClose, onSubmitted }) {
  const [type, setType] = useState('leave');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState(null);
  const [fileIssue, setFileIssue] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [formError, setFormError] = useState('');
  const [success, setSuccess] = useState('');
  const [mine, setMine] = useState([]);
  const [mineLoading, setMineLoading] = useState(false);
  const [mineError, setMineError] = useState('');
  const fileRef = useRef(null);

  const resetFile = () => {
    setFile(null);
    setFileIssue('');
    if (fileRef.current) fileRef.current.value = '';
  };

  const loadMine = async () => {
    setMineLoading(true);
    setMineError('');
    try {
      const response = await api.get('/absence/my-requests');
      setMine(response.data?.requests || []);
    } catch (error) {
      setMineError(error.response?.data?.error || 'Your request history could not be loaded.');
    } finally {
      setMineLoading(false);
    }
  };

  useEffect(() => {
    if (!open) return;
    setSuccess('');
    setFormError('');
    loadMine();
  }, [open]);

  const chooseFile = (event) => {
    const chosen = event.target.files?.[0] || null;
    if (!chosen) return;
    if (chosen.size > MAX_SICK_CARD_MB * 1024 * 1024) {
      setFileIssue(`That image is too large. Keep it under ${MAX_SICK_CARD_MB} MB.`);
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    const looksLikeImage = /^image\//i.test(chosen.type || '') || /\.(jpe?g|png|gif|webp)$/i.test(chosen.name || '');
    if (!looksLikeImage) {
      setFileIssue('Choose a JPG, PNG, GIF or WebP image.');
      setFile(null);
      if (fileRef.current) fileRef.current.value = '';
      return;
    }
    setFileIssue('');
    setFile(chosen);
  };

  const validate = () => {
    const errors = {};
    const start = parseDateOnly(fromDate);
    const end = parseDateOnly(toDate);
    if (!start) errors.fromDate = 'Choose a valid start date.';
    if (!end) errors.toDate = 'Choose a valid end date.';
    if (start && end && end < start) errors.toDate = 'The end date cannot be before the start date.';
    if (!reason.trim()) errors.reason = 'Explain the reason for this request.';
    if (reason.trim().length > MAX_REASON_LENGTH) errors.reason = `Keep the reason to ${MAX_REASON_LENGTH} characters or fewer.`;
    if (type === 'sick_card' && !file) errors.file = 'Attach the medical or sick card image.';
    if (fileIssue) errors.file = fileIssue;
    return errors;
  };

  const submit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    setFormError('');
    setSuccess('');
    const errors = validate();
    if (Object.keys(errors).length) {
      setFormError(Object.values(errors)[0]);
      return;
    }
    setSubmitting(true);
    try {
      const form = new FormData();
      form.append('type', type);
      form.append('fromDate', fromDate);
      form.append('toDate', toDate);
      form.append('reason', reason.trim());
      if (file) form.append('sickCard', file);
      const response = await api.post('/absence/staff-request', form);
      const request = response.data?.request;
      if (!request) throw new Error('The server did not return the submitted request.');
      setType('leave');
      setFromDate('');
      setToDate('');
      setReason('');
      resetFile();
      setSuccess('Your request was sent to the academic office. It still needs their decision.');
      await loadMine();
      onSubmitted?.(request);
    } catch (error) {
      setFormError(
        error.response?.data?.error
        || 'Your request could not be sent. Your answers are still here, so you can try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const footer = (
    <div className="da-drawer-footer">
      <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>Close</button>
      <button type="submit" form="da-personal-leave-form" className="btn btn-primary" disabled={submitting}>
        {submitting ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name="send" size={15} />}
        {submitting ? 'Sending...' : 'Send request'}
      </button>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={submitting ? undefined : onClose}
      title="Request my own leave"
      label="Request my own leave"
      placement="right"
      maxWidth={560}
      footer={footer}
    >
      <div className="da-personal">
        <div className="da-callout da-callout-info">
          <Icon name="info" size={17} />
          <p>
            This is your personal request, not a management action. It goes to the academic office
            for a decision, and you cannot approve it yourself.
          </p>
        </div>

        <form id="da-personal-leave-form" className="da-form" onSubmit={submit} noValidate>
          <div className="da-field">
            <label htmlFor="da-personal-type">Request type</label>
            <select
              id="da-personal-type"
              value={type}
              onChange={(event) => {
                const next = event.target.value;
                setType(next);
                if (next !== 'sick_card') resetFile();
              }}
            >
              {STAFF_REQUEST_TYPES.map((value) => (
                <option key={value} value={value}>{DIRECTOR_TYPE_META[value].label}</option>
              ))}
            </select>
          </div>

          <div className="da-form-row">
            <div className="da-field">
              <label htmlFor="da-personal-from">Start date</label>
              <input
                id="da-personal-from"
                type="date"
                value={fromDate}
                onChange={(event) => setFromDate(event.target.value)}
              />
            </div>
            <div className="da-field">
              <label htmlFor="da-personal-to">End date</label>
              <input
                id="da-personal-to"
                type="date"
                min={fromDate || undefined}
                value={toDate}
                onChange={(event) => setToDate(event.target.value)}
              />
            </div>
          </div>

          <div className="da-field">
            <div className="da-field-head">
              <label htmlFor="da-personal-reason">Reason</label>
              <span className="da-field-count">{reason.length}/{MAX_REASON_LENGTH}</span>
            </div>
            <textarea
              id="da-personal-reason"
              rows={4}
              maxLength={MAX_REASON_LENGTH}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Briefly explain why you need leave or need to report an absence."
            />
          </div>

          {type === 'sick_card' && (
            <div className="da-field">
              <label htmlFor="da-personal-file">Sick card image</label>
              <input
                id="da-personal-file"
                ref={fileRef}
                type="file"
                accept="image/jpeg,image/png,image/gif,image/webp"
                onChange={chooseFile}
              />
              <p className="da-field-help">
                {file ? `${file.name} · ${(file.size / (1024 * 1024)).toFixed(1)} MB` : `JPG, PNG, GIF or WebP · up to ${MAX_SICK_CARD_MB} MB`}
              </p>
            </div>
          )}

          {fileIssue && <p className="da-field-error" role="alert">{fileIssue}</p>}
          {formError && (
            <div className="da-inline-alert" role="alert">
              <Icon name="alertCircle" size={16} />
              <span>{formError}</span>
            </div>
          )}
          {success && (
            <div className="da-inline-alert is-success" role="status">
              <Icon name="checkCircle" size={16} />
              <span>{success}</span>
            </div>
          )}
        </form>

        <section className="da-personal-history" aria-labelledby="da-personal-history-title">
          <div className="da-section-heading">
            <h3 id="da-personal-history-title">My recent requests</h3>
            <button type="button" className="da-text-button" onClick={loadMine} disabled={mineLoading}>
              <Icon name="refresh" size={14} /> Refresh
            </button>
          </div>

          {mineLoading ? (
            <div className="da-history-skeleton" aria-label="Loading your requests">
              <span /><span /><span />
            </div>
          ) : mineError ? (
            <p className="da-field-error" role="alert">{mineError}</p>
          ) : mine.length === 0 ? (
            <p className="da-muted-copy">You have not requested any leave yet.</p>
          ) : (
            <ul className="da-history-list">
              {mine.slice(0, 8).map((request) => (
                <li key={request._id} className="da-history-item">
                  <div>
                    <strong>{typeMeta(request.type).label}</strong>
                    <span>{dateRangeLabel(request)}</span>
                  </div>
                  <div className="da-history-meta">
                    <StatusBadge status={request.status} />
                    {request.createdAt && <small>Sent {formatDateTime(request.createdAt)}</small>}
                    {request.approvedByName && request.status !== 'pending_approval' && (
                      <small>Reviewed by {request.approvedByName}</small>
                    )}
                    {request.staffRemarks && <small>Note: {request.staffRemarks}</small>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {mine.length > 0 && (
            <p className="da-field-help">
              Latest recorded request: {formatDate(mine[0]?.createdAt)}. Decisions appear here after review.
            </p>
          )}
        </section>
      </div>
    </Modal>
  );
}
