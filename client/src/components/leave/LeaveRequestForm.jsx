import { useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import {
  ABSENCE_EXPLANATION,
  LEAVE_PERMISSION,
  MAX_FILE_MB,
  MAX_REASON_LENGTH,
  MAX_RANGE_DAYS,
  REASON_CATEGORIES,
  REQUEST_TYPES,
  calendarDays,
  dateBoundsFor,
  fileError,
  formatDate,
  formatDuration,
  isImageFile,
  isPdfFile,
  reasonCategoryMeta,
  todayDateOnly,
  typeMeta,
  validateDraft
} from '../../pages/student/leaveUtils';

export default function LeaveRequestForm({
  context,
  onSubmitted,
  type: controlledType,
  onTypeChange,
  initialType = ABSENCE_EXPLANATION
}) {
  const maxReasonLength = Number(context?.maxReasonLength) || MAX_REASON_LENGTH;
  const maxRangeDays = Number(context?.maxRangeDays) || MAX_RANGE_DAYS;
  const maxFileMb = Number(context?.maxFileMb) || MAX_FILE_MB;
  const today = context?.today || todayDateOnly();
  const [internalType, setInternalType] = useState(initialType);
  const type = controlledType || internalType;
  const [reasonCategory, setReasonCategory] = useState('');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [reason, setReason] = useState('');
  const [file, setFile] = useState(null);
  const [preview, setPreview] = useState('');
  const [fileIssue, setFileIssue] = useState('');
  const [touched, setTouched] = useState({});
  const [attempted, setAttempted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const fileRef = useRef(null);

  const selectedType = typeMeta(type);
  const selectedCategory = reasonCategoryMeta(reasonCategory);
  const draft = { type, reasonCategory, fromDate, toDate, reason, file };
  const validation = validateDraft(draft, {
    maxReasonLength,
    maxRangeDays,
    maxFileMb,
    today
  });
  const allErrors = { ...validation.errors };
  if (fileIssue) allErrors.file = fileIssue;
  const canSubmit = validation.valid && !fileIssue && !submitting;
  const days = calendarDays(fromDate, toDate);
  const bounds = dateBoundsFor(type, today);
  const showUpload = type === LEAVE_PERMISSION
    || (type === ABSENCE_EXPLANATION && reasonCategory === 'sick_medical');

  const touch = (field) => setTouched((current) => ({ ...current, [field]: true }));
  const errorFor = (field) => ((touched[field] || attempted) ? allErrors[field] : '');

  const resetFileInput = () => {
    if (fileRef.current) fileRef.current.value = '';
  };

  const removeFile = () => {
    setFile(null);
    setPreview('');
    setFileIssue('');
    setTouched((current) => {
      const next = { ...current };
      delete next.file;
      return next;
    });
    resetFileInput();
  };

  const chooseType = (nextType) => {
    if (onTypeChange) onTypeChange(nextType);
    else setInternalType(nextType);
    // A medical document belongs to a Sick / Medical explanation. Switching to
    // leave permission keeps it as a generic supporting document; switching to
    // a non-medical explanation removes it so the server and UI agree.
    if (nextType === ABSENCE_EXPLANATION && reasonCategory && reasonCategory !== 'sick_medical') {
      removeFile();
    }
  };

  const chooseCategory = (nextCategory) => {
    setReasonCategory(nextCategory);
    touch('reasonCategory');
    if (type === ABSENCE_EXPLANATION && nextCategory !== 'sick_medical') removeFile();
  };

  const handleFile = (event) => {
    const chosen = event.target.files?.[0];
    if (!chosen) return;
    touch('file');
    const issue = fileError(chosen, maxFileMb);
    if (issue) {
      setFileIssue(issue);
      setFile(null);
      setPreview('');
      resetFileInput();
      return;
    }
    setFileIssue('');
    setFile(chosen);
    if (isImageFile(chosen)) {
      const reader = new FileReader();
      reader.onload = () => setPreview(String(reader.result || ''));
      reader.readAsDataURL(chosen);
    } else {
      setPreview('');
    }
  };

  const focusFirstInvalid = () => {
    requestAnimationFrame(() => {
      const first = document.querySelector('#leave-request-form [aria-invalid="true"]');
      if (first && typeof first.focus === 'function') first.focus();
    });
  };

  const submit = async (event) => {
    event.preventDefault();
    if (submitting) return;
    setAttempted(true);
    setSubmitError('');
    const result = validateDraft(draft, {
      maxReasonLength,
      maxRangeDays,
      maxFileMb,
      today
    });
    if (!result.valid || fileIssue) {
      setSubmitError('Check the highlighted fields, then submit again.');
      focusFirstInvalid();
      return;
    }

    setSubmitting(true);
    try {
      const form = new FormData();
      // Send both the canonical workflow and the legacy display value so a
      // server that has not yet been upgraded still recognises the request.
      form.append('requestType', type);
      form.append('type', type === LEAVE_PERMISSION ? 'leave' : 'reason');
      form.append('reasonCategory', reasonCategory);
      form.append('fromDate', fromDate);
      form.append('toDate', toDate);
      form.append('reason', reason.trim());
      if (file) form.append('document', file);
      const response = await api.post('/absence', form);
      const request = response.data?.request;
      if (!request) throw new Error('The server did not return the submitted request.');

      // Only clear the form after the server confirms it stored the request.
      setReason('');
      setReasonCategory('');
      setFromDate('');
      setToDate('');
      setTouched({});
      setAttempted(false);
      setSubmitError('');
      setFileIssue('');
      setFile(null);
      setPreview('');
      resetFileInput();
      onSubmitted?.(request);
    } catch (error) {
      setSubmitError(
        error.response?.data?.error ||
        'Your request could not be submitted. Your answers are still here, so you can try again.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form id="leave-request-form" className="lv-form" onSubmit={submit} noValidate>
      <fieldset className="lv-type-fieldset">
        <legend>
          Request type <span className="req" aria-hidden="true">*</span>
          <span className="lv-sr-only">Required</span>
        </legend>
        <div className="lv-type-grid">
          {REQUEST_TYPES.map((option) => (
            <label
              key={option.value}
              className={`lv-type-option${type === option.value ? ' is-selected' : ''}`}
            >
              <input
                type="radio"
                name="leave-type"
                value={option.value}
                checked={type === option.value}
                onChange={() => chooseType(option.value)}
              />
              <span className="lv-type-option-icon" aria-hidden="true"><Icon name={option.icon} size={19} /></span>
              <span className="lv-type-option-copy">
                <strong>{option.label}</strong>
                <small>{option.blurb}</small>
              </span>
              <span className="lv-type-check" aria-hidden="true"><Icon name="checkCircle" size={16} /></span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className={`lv-form-guidance lv-form-guidance-${type === LEAVE_PERMISSION ? 'leave' : 'explanation'}`}>
        <Icon name={type === LEAVE_PERMISSION ? 'calendar' : 'fileText'} size={18} />
        <p>{selectedType.help}</p>
      </div>

      <div className="lv-form-dates">
        <div className={`lv-field${errorFor('fromDate') ? ' has-error' : ''}`}>
          <label htmlFor="leave-from">Start date <span className="req" aria-hidden="true">*</span></label>
          <input
            id="leave-from"
            type="date"
            value={fromDate}
            min={bounds.min || undefined}
            max={bounds.max || undefined}
            onChange={(event) => {
              setFromDate(event.target.value);
              touch('fromDate');
            }}
            aria-invalid={Boolean(errorFor('fromDate'))}
            aria-describedby={errorFor('fromDate') ? 'leave-from-error' : 'leave-date-help'}
          />
          {errorFor('fromDate') && <p id="leave-from-error" className="lv-field-error" role="alert">{allErrors.fromDate}</p>}
        </div>

        <div className={`lv-field${errorFor('toDate') ? ' has-error' : ''}`}>
          <label htmlFor="leave-to">End date <span className="req" aria-hidden="true">*</span></label>
          <input
            id="leave-to"
            type="date"
            value={toDate}
            min={fromDate || bounds.min || undefined}
            max={bounds.max || undefined}
            onChange={(event) => {
              setToDate(event.target.value);
              touch('toDate');
            }}
            aria-invalid={Boolean(errorFor('toDate'))}
            aria-describedby={errorFor('toDate') ? 'leave-to-error' : 'leave-date-help'}
          />
          {errorFor('toDate') && <p id="leave-to-error" className="lv-field-error" role="alert">{allErrors.toDate}</p>}
        </div>
      </div>
      <p id="leave-date-help" className="lv-field-help">
        {type === LEAVE_PERMISSION
          ? 'Leave permission is for future dates. A single-day request uses the same start and end date.'
          : 'An absence explanation is for dates that have already happened. A single-day request uses the same start and end date.'}
      </p>

      <div className={`lv-duration-preview${days && days > 0 ? ' is-ready' : ''}`} aria-live="polite">
        <span className="lv-duration-icon" aria-hidden="true"><Icon name="calendar" size={18} /></span>
        {days && days > 0 ? (
          <div>
            <strong>Requested period</strong>
            <p>
              {formatDate(fromDate)} - {formatDate(toDate)}
              <span>{formatDuration(days)}</span>
            </p>
          </div>
        ) : (
          <div>
            <strong>Requested period</strong>
            <p>Choose both dates to preview the duration. Duration is counted in calendar days.</p>
          </div>
        )}
      </div>

      <div className={`lv-field${errorFor('reasonCategory') ? ' has-error' : ''}`}>
        <label htmlFor="leave-reason-category">Reason category <span className="req" aria-hidden="true">*</span></label>
        <select
          id="leave-reason-category"
          value={reasonCategory}
          onChange={(event) => chooseCategory(event.target.value)}
          aria-invalid={Boolean(errorFor('reasonCategory'))}
          aria-describedby={errorFor('reasonCategory') ? 'leave-category-error' : 'leave-category-help'}
        >
          <option value="">Choose a category</option>
          {REASON_CATEGORIES.map((category) => (
            <option key={category.value} value={category.value}>{category.label}</option>
          ))}
        </select>
        {errorFor('reasonCategory')
          ? <p id="leave-category-error" className="lv-field-error" role="alert">{allErrors.reasonCategory}</p>
          : <p id="leave-category-help" className="lv-field-help">{selectedCategory?.description || 'Pick the closest match. The school uses this for attendance reporting.'}</p>}
      </div>

      <div className={`lv-field${errorFor('reason') ? ' has-error' : ''}`}>
        <div className="lv-field-head">
          <label htmlFor="leave-reason">Explanation <span className="req" aria-hidden="true">*</span></label>
          <span className={`lv-counter${reason.length > maxReasonLength * 0.9 ? ' is-near-limit' : ''}`}>
            {reason.length}/{maxReasonLength}
          </span>
        </div>
        <textarea
          id="leave-reason"
          rows={5}
          value={reason}
          maxLength={maxReasonLength}
          onChange={(event) => {
            setReason(event.target.value);
            touch('reason');
          }}
          placeholder={type === LEAVE_PERMISSION
            ? 'Explain why you need permission to be away...'
            : 'Explain what happened on the day you were absent...'}
          aria-invalid={Boolean(errorFor('reason'))}
          aria-describedby={errorFor('reason') ? 'leave-reason-error' : 'leave-reason-help'}
        />
        {errorFor('reason')
          ? <p id="leave-reason-error" className="lv-field-error" role="alert">{allErrors.reason}</p>
          : <p id="leave-reason-help" className="lv-field-help">Share only what the school needs to understand the request.</p>}
      </div>

      {showUpload && (
        <div className={`lv-field lv-upload-field${errorFor('file') ? ' has-error' : ''}`}>
          <div className="lv-field-head">
            <label htmlFor="leave-document">
              {type === LEAVE_PERMISSION ? 'Supporting document' : 'Medical document'}
              <span className="lv-optional"> (optional)</span>
            </label>
            <span className="lv-field-help">PDF, JPG or PNG - up to {maxFileMb} MB</span>
          </div>
          <input
            id="leave-document"
            ref={fileRef}
            type="file"
            className="lv-file-input"
            accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
            onChange={handleFile}
            aria-invalid={Boolean(errorFor('file'))}
            aria-describedby={errorFor('file') ? 'leave-file-error' : 'leave-file-help'}
          />
          {file ? (
            <div className="lv-upload-preview">
              {preview ? (
                <img src={preview} alt="Preview of the document you selected" />
              ) : (
                <span className="lv-upload-preview-icon" aria-hidden="true">
                  <Icon name={isPdfFile(file) ? 'file' : 'image'} size={24} />
                </span>
              )}
              <div>
                <strong>{file.name || 'Selected document'}</strong>
                <span>{`${(file.size / (1024 * 1024)).toFixed(1)} MB`}</span>
              </div>
              <button type="button" className="btn btn-ghost btn-sm" onClick={removeFile}>Remove</button>
            </div>
          ) : (
            <label htmlFor="leave-document" className="lv-upload-drop">
              <span className="lv-upload-icon" aria-hidden="true"><Icon name="upload" size={22} /></span>
              <span>
                <strong>Choose a document</strong>
                <small>{type === LEAVE_PERMISSION
                  ? 'Optional evidence for the school reviewer.'
                  : 'A medical certificate or sick card for a Sick / Medical explanation.'}</small>
              </span>
            </label>
          )}
          {errorFor('file')
            ? <p id="leave-file-error" className="lv-field-error" role="alert">{allErrors.file}</p>
            : <p id="leave-file-help" className="lv-field-help">The document is private and visible only to you, your family and authorised school staff.</p>}
        </div>
      )}

      {!showUpload && type === ABSENCE_EXPLANATION && (
        <p className="lv-field-help lv-document-hint">
          <Icon name="shield" size={14} />
          Medical documents are only requested for Sick / Medical explanations. You can submit this request without one.
        </p>
      )}

      {submitError && (
        <div className="lv-form-alert" role="alert">
          <Icon name="alertCircle" size={17} />
          <span>{submitError}</span>
        </div>
      )}

      <div className="lv-form-footer">
        <p className="lv-form-footnote">
          <Icon name="shield" size={14} />
          Submitting creates a pending request. It does not approve leave.
        </p>
        <button type="submit" className="btn btn-primary lv-submit" disabled={!canSubmit}>
          {submitting ? <span className="spinner spinner-sm" aria-hidden="true" /> : <Icon name="send" size={16} />}
          {submitting ? 'Submitting request...' : selectedType.action}
        </button>
      </div>
    </form>
  );
}
