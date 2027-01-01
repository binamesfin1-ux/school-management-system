import { useCallback, useEffect, useState } from 'react';
import api from '../../api';
import Modal from '../ui/Modal';
import Icon from '../Icon';
import LeaveStatusBadge from '../leave/LeaveStatusBadge';
import {
  ABSENCE_EXPLANATION,
  LEAVE_PERMISSION,
  MAX_FILE_MB,
  MAX_RANGE_DAYS,
  MAX_REASON_LENGTH,
  REASON_CATEGORIES,
  REQUEST_TYPES,
  attendanceOutcome,
  calendarDays,
  dateBoundsFor,
  dateRangeLabel,
  durationFor,
  fileError,
  formatDate,
  reasonCategoryLabel,
  statusMeta,
  todayDateOnly,
  typeMeta,
  validateDraft
} from '../../pages/student/leaveUtils';
import '../../pages/student/leave.css';

export default function StudentAbsenceDrawer({ student, onClose }) {
  const [requests, setRequests] = useState([]);
  const [context, setContext] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [type, setType] = useState(ABSENCE_EXPLANATION);
  const [reasonCategory, setReasonCategory] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState(null);
  const [fileIssue, setFileIssue] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const studentId = student?.studentId || '';
  const studentName = `${student?.firstName || ''} ${student?.lastName || ''}`.trim() || studentId;

  const load = useCallback(async () => {
    if (!studentId) return;
    setLoading(true);
    setError('');
    try {
      const response = await api.get('/absence/student-requests', { params: { studentId } });
      setRequests(Array.isArray(response.data?.requests) ? response.data.requests : []);
      setContext(response.data?.context || null);
    } catch (loadError) {
      setError(loadError.response?.data?.error || 'Could not load this student\'s absence records.');
      setRequests([]);
    } finally {
      setLoading(false);
    }
  }, [studentId]);

  useEffect(() => {
    let active = true;
    const fetchHistory = async () => {
      if (!studentId) {
        if (active) setLoading(false);
        return;
      }
      try {
        const response = await api.get('/absence/student-requests', { params: { studentId } });
        if (!active) return;
        setRequests(Array.isArray(response.data?.requests) ? response.data.requests : []);
        setContext(response.data?.context || null);
        setError('');
      } catch (loadError) {
        if (!active) return;
        setError(loadError.response?.data?.error || 'Could not load this student\'s absence records.');
        setRequests([]);
      } finally {
        if (active) setLoading(false);
      }
    };
    fetchHistory();
    return () => { active = false; };
  }, [studentId]);

  if (!student) return null;

  const today = context?.today || todayDateOnly();
  const maxReasonLength = Number(context?.maxReasonLength) || MAX_REASON_LENGTH;
  const maxRangeDays = Number(context?.maxRangeDays) || MAX_RANGE_DAYS;
  const maxFileMb = Number(context?.maxFileMb) || MAX_FILE_MB;
  const selectedType = typeMeta(type);
  const selectedCategory = REASON_CATEGORIES.find((category) => category.value === reasonCategory);
  const bounds = dateBoundsFor(type, today);
  const days = calendarDays(fromDate, toDate);
  const showUpload = type === LEAVE_PERMISSION
    || (type === ABSENCE_EXPLANATION && reasonCategory === 'sick_medical');
  const validation = validateDraft(
    { type, reasonCategory, fromDate, toDate, reason, file },
    { maxReasonLength, maxRangeDays, maxFileMb, today }
  );
  const errors = { ...validation.errors };
  if (fileIssue) errors.file = fileIssue;
  const canSubmit = validation.valid && !fileIssue && !submitting;

  const chooseFile = (event) => {
    const chosen = event.target.files?.[0] || null;
    if (!chosen) {
      setFile(null);
      setFileIssue('');
      return;
    }
    const issue = fileError(chosen, maxFileMb);
    if (issue) {
      setFile(null);
      setFileIssue(issue);
      event.target.value = '';
      return;
    }
    setFile(chosen);
    setFileIssue('');
  };

  const submit = async (event) => {
    event.preventDefault();
    if (!canSubmit) {
      setError('Check the highlighted fields, then submit again.');
      return;
    }
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const form = new FormData();
      form.append('studentId', studentId);
      form.append('requestType', type);
      form.append('type', type === LEAVE_PERMISSION ? 'leave' : 'reason');
      form.append('reasonCategory', reasonCategory);
      form.append('fromDate', fromDate);
      form.append('toDate', toDate);
      form.append('reason', reason.trim());
      if (file) form.append('document', file);
      const response = await api.post('/absence/student-request', form);
      const request = response.data?.request;
      if (request) setRequests((current) => [request, ...current.filter((row) => row._id !== request._id)]);
      setNotice(`${selectedType.label} submitted for ${studentName}. It is now waiting for school review.`);
      setReasonCategory('');
      setFromDate('');
      setToDate('');
      setReason('');
      setFile(null);
      setFileIssue('');
    } catch (submitError) {
      setError(submitError.response?.data?.error || 'Could not submit the request for this student.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal
      open
      onClose={onClose}
      placement="right"
      maxWidth={560}
      zIndex={1100}
      label={`Absence and leave for ${studentName}`}
      title={
        <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <span>Absence &amp; Leave</span>
          <span className="text-muted" style={{ fontSize: 12.5, fontWeight: 400 }}>
            {studentName} - Grade {student.grade ?? '-'}{student.section ? ` / ${student.section}` : ''}
          </span>
        </span>
      }
    >
      <div className="sp-absence-drawer">
        <div className="lv-form-guidance">
          <Icon name="shield" size={17} />
          <p>
            You can raise a request for this student because you can already view their record.
            The student's homeroom teacher and the academic office still make the decision.
          </p>
        </div>

        <form className="lv-form" onSubmit={submit} noValidate>
          <fieldset className="lv-type-fieldset">
            <legend>Request type <span className="req" aria-hidden="true">*</span></legend>
            <div className="lv-type-grid">
              {REQUEST_TYPES.map((option) => (
                <label key={option.value} className={`lv-type-option${type === option.value ? ' is-selected' : ''}`}>
                  <input
                    type="radio"
                    name="drawer-leave-type"
                    value={option.value}
                    checked={type === option.value}
                    onChange={() => setType(option.value)}
                  />
                  <span className="lv-type-option-icon" aria-hidden="true"><Icon name={option.icon} size={18} /></span>
                  <span className="lv-type-option-copy">
                    <strong>{option.workflowLabel || option.label}</strong>
                    <small>{option.blurb}</small>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>

          <div className="lv-form-dates">
            <div className="lv-field">
              <label htmlFor="drawer-from">Start date <span className="req" aria-hidden="true">*</span></label>
              <input
                id="drawer-from"
                type="date"
                value={fromDate}
                min={bounds.min || undefined}
                max={bounds.max || undefined}
                onChange={(event) => setFromDate(event.target.value)}
              />
            </div>
            <div className="lv-field">
              <label htmlFor="drawer-to">End date <span className="req" aria-hidden="true">*</span></label>
              <input
                id="drawer-to"
                type="date"
                value={toDate}
                min={fromDate || bounds.min || undefined}
                max={bounds.max || undefined}
                onChange={(event) => setToDate(event.target.value)}
              />
            </div>
          </div>
          <p className="lv-field-help">
            {type === LEAVE_PERMISSION
              ? 'Leave permission is for future dates. Weekends and school holidays are skipped when it is applied.'
              : 'An absence explanation is for dates that have already happened. The attendance record stays an absence.'}
            {days ? ` ${durationFor({ fromDate, toDate })} selected.` : ''}
          </p>

          <div className="lv-field">
            <label htmlFor="drawer-category">Reason category <span className="req" aria-hidden="true">*</span></label>
            <select
              id="drawer-category"
              value={reasonCategory}
              onChange={(event) => {
                setReasonCategory(event.target.value);
                if (type === ABSENCE_EXPLANATION && event.target.value !== 'sick_medical') {
                  setFile(null);
                  setFileIssue('');
                }
              }}
            >
              <option value="">Choose a category</option>
              {REASON_CATEGORIES.map((category) => (
                <option key={category.value} value={category.value}>{category.label}</option>
              ))}
            </select>
            <p className="lv-field-help">{selectedCategory?.description || 'Pick the closest match for attendance reporting.'}</p>
          </div>

          <div className="lv-field">
            <div className="lv-field-head">
              <label htmlFor="drawer-reason">Explanation <span className="req" aria-hidden="true">*</span></label>
              <span className="lv-counter">{reason.length}/{maxReasonLength}</span>
            </div>
            <textarea
              id="drawer-reason"
              rows={4}
              value={reason}
              maxLength={maxReasonLength}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Briefly explain the absence or the planned leave..."
            />
          </div>

          {showUpload && (
            <div className="lv-field">
              <label htmlFor="drawer-file">
                {type === LEAVE_PERMISSION ? 'Supporting document' : 'Medical document'}
                <span className="lv-optional"> (optional)</span>
              </label>
              <input
                id="drawer-file"
                type="file"
                accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
                onChange={chooseFile}
              />
              <p className="lv-field-help">PDF, JPG or PNG, up to {maxFileMb} MB.</p>
              {file && <p className="lv-field-help">Selected: {file.name}</p>}
              {fileIssue && <p className="lv-field-error">{fileIssue}</p>}
            </div>
          )}

          {(Object.keys(errors).length > 0 && (fromDate || reason || reasonCategory)) && (
            <div className="lv-form-alert" role="alert">
              <Icon name="alertCircle" size={16} />
              <span>{Object.values(errors)[0]}</span>
            </div>
          )}
          {error && (
            <div className="lv-form-alert" role="alert">
              <Icon name="alertCircle" size={16} />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="lv-form-alert" role="status" style={{ borderColor: 'var(--success)', background: 'var(--tint-green)' }}>
              <Icon name="checkCircle" size={16} />
              <span>{notice}</span>
            </div>
          )}

          <div className="lv-form-footer">
            <p className="lv-form-footnote">
              <Icon name="shield" size={14} />
              The request is attributed to the student and reviewed through the normal queue.
            </p>
            <button className="btn btn-primary" type="submit" disabled={!canSubmit}>
              {submitting ? 'Submitting...' : selectedType.action}
            </button>
          </div>
        </form>

        <section style={{ marginTop: 22 }} aria-labelledby="drawer-history-title">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
            <div>
              <span className="lv-eyebrow">History</span>
              <h3 id="drawer-history-title" style={{ margin: '3px 0 0', fontSize: 15 }}>Absence &amp; leave requests</h3>
            </div>
            <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={loading}>
              <Icon name="refresh" size={14} /> {loading ? 'Loading...' : 'Refresh'}
            </button>
          </div>

          {error && requests.length === 0 ? (
            <p className="text-muted" style={{ fontSize: 12.5, marginTop: 10 }}>{error}</p>
          ) : loading && requests.length === 0 ? (
            <p className="text-muted" style={{ fontSize: 12.5, marginTop: 10 }}>Loading requests...</p>
          ) : requests.length === 0 ? (
            <p className="text-muted" style={{ fontSize: 12.5, marginTop: 10 }}>No absence or leave requests yet.</p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 10 }}>
              {requests.map((request) => {
                const outcome = attendanceOutcome(request);
                const status = statusMeta(request.status);
                return (
                  <article key={request._id} className="glass panel" style={{ padding: 12, borderRadius: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 8 }}>
                      <div style={{ minWidth: 0 }}>
                        <strong style={{ fontSize: 13 }}>{typeMeta(request).label}</strong>
                        <div className="text-muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                          {dateRangeLabel(request)} - {durationFor(request)}
                        </div>
                      </div>
                      <LeaveStatusBadge status={request.status} />
                    </div>
                    <div className="text-muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                      {reasonCategoryLabel(request.reasonCategory) || 'No category'} · Submitted {formatDate(request.createdAt)}
                    </div>
                    {request.reason && <p style={{ fontSize: 12.5, marginTop: 6 }}>{request.reason}</p>}
                    {outcome && (
                      <p className="text-muted" style={{ fontSize: 11.5, marginTop: 6 }}>
                        <strong style={{ color: outcome.tone === 'warning' ? 'var(--warning)' : 'var(--success)' }}>{outcome.label}:</strong> {outcome.detail}
                      </p>
                    )}
                    {request.attendanceIssue && <p style={{ fontSize: 11.5, marginTop: 4, color: 'var(--warning)' }}>{request.attendanceIssue}</p>}
                    {request.staffRemarks && <p className="text-muted" style={{ fontSize: 11.5, marginTop: 4 }}>Reviewer: {request.staffRemarks}</p>}
                    <span className="text-muted" style={{ fontSize: 11 }}>{status.label}</span>
                  </article>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </Modal>
  );
}
