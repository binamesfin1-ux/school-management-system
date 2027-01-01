import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import TransferStatusBadge from './TransferStatusBadge';
import {
  DEFAULT_REASONS, fileSize, formatDate, initialsOf, placementOf, todayISO, tomorrowISO
} from './transferUtils';

const STEPS = [
  { key: 'students', label: 'Students' },
  { key: 'destination', label: 'Destination' },
  { key: 'details', label: 'Details' },
  { key: 'review', label: 'Review' }
];

const ALLOWED_EXTENSIONS = ['pdf', 'jpg', 'jpeg', 'png', 'webp', 'doc', 'docx'];
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_FILES = 5;
const MAX_NOTES = 500;
const MAX_BULK = 50;

function makeKey() {
  try {
    if (globalThis.crypto?.randomUUID) return globalThis.crypto.randomUUID();
  } catch { /* older browser */ }
  return `tr-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function validateFile(file) {
  const extension = String(file.name || '').split('.').pop().toLowerCase();
  if (!ALLOWED_EXTENSIONS.includes(extension)) {
    return `“${file.name}” is not a supported file type. Use PDF, JPG, PNG, WEBP, DOC or DOCX.`;
  }
  if (file.size > MAX_FILE_BYTES) {
    return `“${file.name}” is larger than 10 MB.`;
  }
  return '';
}

function SummaryRow({ label, value }) {
  return (
    <div className="tf-review-row">
      <span>{label}</span>
      <strong>{value || '—'}</strong>
    </div>
  );
}

export default function TransferRequestDrawer({
  open, onClose, onCreated, destinations = [], reasons = [], isDirector = false, defaultAction = ''
}) {
  const [step, setStep] = useState(0);
  const [studentQuery, setStudentQuery] = useState('');
  const [studentResults, setStudentResults] = useState([]);
  const [studentsLoading, setStudentsLoading] = useState(false);
  const [studentsError, setStudentsError] = useState('');
  const [selectedStudents, setSelectedStudents] = useState([]);
  const [destinationQuery, setDestinationQuery] = useState('');
  const [selectedSchool, setSelectedSchool] = useState(null);
  const [reasonCode, setReasonCode] = useState('');
  const [reasonDetail, setReasonDetail] = useState('');
  const [effectiveDate, setEffectiveDate] = useState(tomorrowISO());
  const [notes, setNotes] = useState('');
  const [files, setFiles] = useState([]);
  const [stepError, setStepError] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState(null);
  const [clientKey, setClientKey] = useState(makeKey());
  const fileInputRef = useRef(null);
  const searchTimer = useRef(null);

  const reasonOptions = reasons?.length ? reasons : DEFAULT_REASONS;

  const reset = useCallback(() => {
    setStep(0);
    setStudentQuery('');
    setStudentResults([]);
    setStudentsError('');
    setSelectedStudents([]);
    setDestinationQuery('');
    setSelectedSchool(null);
    setReasonCode('');
    setReasonDetail('');
    setEffectiveDate(tomorrowISO());
    setNotes('');
    setFiles([]);
    setStepError('');
    setError('');
    setResult(null);
    setClientKey(makeKey());
  }, []);

  useEffect(() => {
    if (!open) return;
    reset();
  }, [open, reset]);

  // Search is debounced. The first page loads without a query so an
  // administrator immediately sees who is enrolled and why anyone is blocked.
  useEffect(() => {
    if (!open || step !== 0 || result) return undefined;
    let cancelled = false;
    if (searchTimer.current) window.clearTimeout(searchTimer.current);
    setStudentsLoading(true);
    setStudentsError('');
    searchTimer.current = window.setTimeout(() => {
      api.get('/transfer/students', { params: { search: studentQuery.trim(), limit: 50 } })
        .then((response) => {
          if (cancelled) return;
          setStudentResults(response.data.students || []);
        })
        .catch((err) => {
          if (cancelled) return;
          setStudentsError(err.response?.data?.error || 'Students could not be loaded.');
          setStudentResults([]);
        })
        .finally(() => { if (!cancelled) setStudentsLoading(false); });
    }, studentQuery ? 280 : 0);
    return () => {
      cancelled = true;
      if (searchTimer.current) window.clearTimeout(searchTimer.current);
    };
  }, [open, step, studentQuery, result]);

  const filteredDestinations = useMemo(() => {
    const query = destinationQuery.trim().toLowerCase();
    if (!query) return destinations;
    return destinations.filter((school) => (
      String(school.name || '').toLowerCase().includes(query)
      || String(school.code || '').toLowerCase().includes(query)
      || String(school.region || '').toLowerCase().includes(query)
      || String(school.location || '').toLowerCase().includes(query)
    ));
  }, [destinationQuery, destinations]);

  const selectedReason = reasonOptions.find((reason) => reason.value === reasonCode);
  const selectedCount = selectedStudents.length;
  const isBulk = selectedCount > 1;

  const isPicked = useCallback(
    (student) => selectedStudents.some((item) => String(item.studentId) === String(student.studentId)),
    [selectedStudents]
  );

  const selectableResults = useMemo(
    () => studentResults.filter((student) => student.eligibility?.eligible !== false),
    [studentResults]
  );
  const allSelectablePicked = selectableResults.length > 0 && selectableResults.every(isPicked);
  const remainingSlots = MAX_BULK - selectedCount;

  const toggleStudent = (student) => {
    if (student.eligibility?.eligible === false) return;
    const exists = selectedStudents.some((item) => String(item.studentId) === String(student.studentId));
    if (exists) {
      setSelectedStudents(selectedStudents.filter((item) => String(item.studentId) !== String(student.studentId)));
      setStepError('');
      return;
    }
    if (selectedStudents.length >= MAX_BULK) {
      setStepError(`You can transfer up to ${MAX_BULK} students at a time.`);
      return;
    }
    setSelectedStudents([...selectedStudents, student]);
    setStepError('');
  };

  const removeStudent = (studentId) => {
    setSelectedStudents((current) => current.filter((item) => String(item.studentId) !== String(studentId)));
    setStepError('');
  };

  const toggleSelectAllVisible = () => {
    if (!selectableResults.length) return;
    if (allSelectablePicked) {
      setSelectedStudents((current) => current.filter((item) => (
        !selectableResults.some((resultStudent) => String(resultStudent.studentId) === String(item.studentId))
      )));
      setStepError('');
      return;
    }
    const additions = selectableResults.filter((student) => !isPicked(student));
    const room = Math.max(0, MAX_BULK - selectedStudents.length);
    if (room === 0) {
      setStepError(`You can transfer up to ${MAX_BULK} students at a time.`);
      return;
    }
    if (additions.length > room) {
      setSelectedStudents([...selectedStudents, ...additions.slice(0, room)]);
      setStepError(`Only ${room} more student${room === 1 ? '' : 's'} could be added — the limit is ${MAX_BULK} per transfer.`);
      return;
    }
    setSelectedStudents([...selectedStudents, ...additions]);
    setStepError('');
  };

  const validateStep = (target = step) => {
    if (target === 0) {
      if (!selectedStudents.length) return 'Choose at least one student who is transferring.';
      const blocked = selectedStudents.find((student) => student.eligibility && student.eligibility.eligible === false);
      if (blocked) return blocked.eligibility.reason || 'This student cannot be transferred right now.';
    }
    if (target === 1 && !selectedSchool) return 'Choose a receiving school.';
    if (target === 2) {
      if (!reasonCode) return 'Choose a transfer reason.';
      if (reasonCode === 'other' && !reasonDetail.trim()) return 'Describe the reason when you choose “Other”.';
      if (!effectiveDate) return 'Choose an effective date.';
      if (effectiveDate < todayISO()) return 'The effective date cannot be in the past.';
    }
    return '';
  };

  const goNext = () => {
    const message = validateStep();
    if (message) {
      setStepError(message);
      return;
    }
    setStepError('');
    setError('');
    setStep((current) => Math.min(STEPS.length - 1, current + 1));
  };

  const goBack = () => {
    setStepError('');
    setError('');
    setStep((current) => Math.max(0, current - 1));
  };

  const addFiles = (event) => {
    const incoming = Array.from(event.target.files || []);
    if (!incoming.length) return;
    const next = [...files];
    const problems = [];
    for (const file of incoming) {
      if (next.length >= MAX_FILES) {
        problems.push(`You can attach at most ${MAX_FILES} documents.`);
        break;
      }
      const problem = validateFile(file);
      if (problem) problems.push(problem);
      else next.push(file);
    }
    setFiles(next);
    setStepError(problems[0] || '');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  const removeFile = (index) => {
    setFiles((current) => current.filter((_, i) => i !== index));
  };

  const uploadFilesToTransfer = async (transferId) => {
    let failures = 0;
    for (const file of files) {
      const form = new FormData();
      form.append('category', 'supporting');
      form.append('file', file);
      try {
        await api.post(`/transfer/${transferId}/documents`, form, {
          headers: { 'Content-Type': 'multipart/form-data' }
        });
      } catch {
        failures += 1;
      }
    }
    return failures;
  };

  const handleSubmit = async () => {
    for (let index = 0; index < STEPS.length; index += 1) {
      const message = validateStep(index);
      if (message) {
        setStep(index);
        setStepError(message);
        return;
      }
    }
    if (submitting) return;
    setSubmitting(true);
    setError('');
    try {
      if (!isBulk) {
        const student = selectedStudents[0];
        const response = await api.post('/transfer', {
          studentId: student.studentId,
          destinationSchoolId: selectedSchool._id,
          reasonCode,
          reason: selectedReason?.label || 'Other',
          reasonDetail: reasonCode === 'other' ? reasonDetail.trim() : '',
          notes: notes.trim(),
          effectiveDate,
          clientRequestId: clientKey
        });
        const transfer = response.data?.transfer;
        let uploadFailures = 0;
        if (transfer && files.length && !response.data?.duplicate) {
          uploadFailures = await uploadFilesToTransfer(transfer._id);
        }
        onCreated?.({ transfer, uploadFailures, duplicate: !!response.data?.duplicate });
      } else {
        const response = await api.post('/transfer/bulk', {
          studentIds: selectedStudents.map((student) => student.studentId),
          destinationSchoolId: selectedSchool._id,
          reasonCode,
          reason: selectedReason?.label || 'Other',
          reasonDetail: reasonCode === 'other' ? reasonDetail.trim() : '',
          notes: notes.trim(),
          effectiveDate,
          clientRequestId: clientKey
        });
        const data = response.data || {};
        const created = data.created || [];
        const duplicates = data.duplicates || [];
        const skipped = data.skipped || [];
        let uploadFailures = 0;
        if (files.length) {
          for (const transfer of created) {
            uploadFailures += await uploadFilesToTransfer(transfer._id);
          }
        }
        const outcome = {
          requested: selectedStudents.length,
          created,
          duplicates,
          skipped,
          uploadFailures
        };
        setResult(outcome);
        onCreated?.({ ...outcome, bulk: true, keepOpen: true });
      }
    } catch (err) {
      const status = err.response?.status;
      const message = err.response?.data?.error || 'The transfer request could not be submitted.';
      if (status === 409 && err.response?.data?.code === 'existing_transfer') {
        setError(`${message} Open the existing transfer from the register instead of creating a duplicate.`);
      } else {
        setError(message);
      }
      // A retry must not create two requests: keep the same client key.
    } finally {
      setSubmitting(false);
    }
  };

  const submitLabel = isDirector
    ? (isBulk ? `Release ${selectedCount} Students` : 'Review and Release Student')
    : (isBulk ? `Submit ${selectedCount} Students for Director Review` : 'Submit for Director Review');

  const footer = result ? (
    <div className="tf-wizard-footer">
      <div className="tf-wizard-footer-left">
        <button type="button" className="btn btn-ghost" onClick={reset} disabled={submitting}>
          Start another
        </button>
      </div>
      <div className="tf-wizard-footer-right">
        <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
      </div>
    </div>
  ) : (
    <div className="tf-wizard-footer">
      <div className="tf-wizard-footer-left">
        {step > 0 && (
          <button type="button" className="btn btn-ghost" onClick={goBack} disabled={submitting}>
            <Icon name="chevronLeft" size={15} /> Back
          </button>
        )}
      </div>
      <div className="tf-wizard-footer-right">
        <button type="button" className="btn btn-ghost" onClick={onClose} disabled={submitting}>Cancel</button>
        {step < STEPS.length - 1 ? (
          <button type="button" className="btn btn-primary" onClick={goNext}>
            Continue <Icon name="chevronRight" size={15} />
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={handleSubmit} disabled={submitting}>
            {submitting ? 'Submitting…' : submitLabel}
          </button>
        )}
      </div>
    </div>
  );

  return (
    <Modal
      open={open}
      onClose={() => { if (!submitting) onClose?.(); }}
      title={defaultAction || 'New Transfer'}
      placement="right"
      maxWidth={760}
      footer={footer}
      label="Create a student transfer"
    >
      <div className="tf-wizard">
        {!result && (
          <ol className="tf-wizard-steps" aria-label="Transfer request steps">
            {STEPS.map((item, index) => (
              <li
                key={item.key}
                className={`tf-wizard-step${index === step ? ' tf-wizard-step-current' : ''}${index < step ? ' tf-wizard-step-done' : ''}`}
                aria-current={index === step ? 'step' : undefined}
              >
                <span className="tf-wizard-step-number">{index < step ? <Icon name="check" size={12} /> : index + 1}</span>
                <span className="tf-wizard-step-label">{item.label}</span>
              </li>
            ))}
          </ol>
        )}

        {stepError && <div className="tf-inline-error" role="alert">{stepError}</div>}
        {error && <div className="tf-inline-error" role="alert">{error}</div>}

        {result ? (
          <section className="tf-wizard-panel tf-result" aria-labelledby="tf-result-title">
            <div className={`tf-result-hero${result.skipped.length ? ' tf-result-hero-warn' : ''}`}>
              <span className="tf-result-icon">
                <Icon name={result.skipped.length ? 'alertTriangle' : 'checkCircle'} size={22} />
              </span>
              <div>
                <h3 id="tf-result-title">Transfer requests submitted</h3>
                <p className="tf-muted">
                  {result.created.length} created
                  {result.duplicates.length ? ` · ${result.duplicates.length} already existed` : ''}
                  {result.skipped.length ? ` · ${result.skipped.length} skipped` : ''}
                </p>
              </div>
            </div>

            {result.created.length > 0 && (
              <div className="tf-result-group">
                <h4>Created ({result.created.length})</h4>
                <ul className="tf-result-list">
                  {result.created.map((transfer) => (
                    <li key={transfer._id}>
                      <span className="tf-result-mark is-ok"><Icon name="check" size={12} /></span>
                      <span className="tf-result-copy">
                        <strong>{transfer.studentName}</strong>
                        <small>{transfer.reference || 'Reference pending'}</small>
                      </span>
                      <TransferStatusBadge status={transfer.status} size="sm" />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.duplicates.length > 0 && (
              <div className="tf-result-group">
                <h4>Already existed ({result.duplicates.length})</h4>
                <ul className="tf-result-list">
                  {result.duplicates.map((transfer) => (
                    <li key={transfer._id}>
                      <span className="tf-result-mark is-warn"><Icon name="history" size={12} /></span>
                      <span className="tf-result-copy">
                        <strong>{transfer.studentName}</strong>
                        <small>{transfer.reference || 'Reference pending'} · this student was already submitted</small>
                      </span>
                      <TransferStatusBadge status={transfer.status} size="sm" />
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.skipped.length > 0 && (
              <div className="tf-result-group">
                <h4>Skipped ({result.skipped.length})</h4>
                <ul className="tf-result-list">
                  {result.skipped.map((item) => (
                    <li key={`${item.studentId}-${item.code || 'skip'}`}>
                      <span className="tf-result-mark is-blocked"><Icon name="alertTriangle" size={12} /></span>
                      <span className="tf-result-copy">
                        <strong>{item.name || item.studentId}</strong>
                        <small>{item.studentId ? `${item.studentId} · ` : ''}{item.reason}</small>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            {result.uploadFailures > 0 && (
              <p className="tf-inline-warning">
                {result.uploadFailures} supporting document{result.uploadFailures === 1 ? '' : 's'} could not be attached.
                You can upload them from each transfer’s detail drawer.
              </p>
            )}
          </section>
        ) : (
          <>
            {step === 0 && (
              <section className="tf-wizard-panel" aria-labelledby="tf-step-students">
                <div className="tf-wizard-heading">
                  <div>
                    <h3 id="tf-step-students">Select students</h3>
                    <p className="tf-muted">
                      Search by name or student ID, then pick one or several eligible students. Ineligible students stay visible with the reason.
                    </p>
                  </div>
                  {selectedCount > 0 && (
                    <span className="tf-pick-count">{selectedCount} selected</span>
                  )}
                </div>

                <label className="tf-search">
                  <Icon name="search" size={16} />
                  <span className="tf-sr-only">Search students</span>
                  <input
                    type="search"
                    value={studentQuery}
                    onChange={(event) => setStudentQuery(event.target.value)}
                    placeholder="Name or student ID…"
                    autoComplete="off"
                  />
                  {studentQuery && (
                    <button
                      type="button"
                      className="tf-search-clear"
                      onClick={() => setStudentQuery('')}
                      aria-label="Clear student search"
                    >
                      <Icon name="x" size={12} />
                    </button>
                  )}
                </label>

                <div className="tf-pick-toolbar">
                  <span className="tf-muted">
                    {studentsLoading
                      ? 'Searching…'
                      : studentQuery
                        ? `${studentResults.length} result${studentResults.length === 1 ? '' : 's'} for “${studentQuery.trim()}”`
                        : `${studentResults.length} student${studentResults.length === 1 ? '' : 's'} shown — search to find others`}
                  </span>
                  {selectableResults.length > 0 && (
                    <button
                      type="button"
                      className="tf-link-btn"
                      onClick={toggleSelectAllVisible}
                      disabled={!allSelectablePicked && remainingSlots <= 0}
                    >
                      {allSelectablePicked
                        ? 'Clear visible selection'
                        : `Select all eligible (${selectableResults.length})`}
                    </button>
                  )}
                </div>

                {studentsError && <div className="tf-inline-error" role="alert">{studentsError}</div>}
                {studentsLoading && (
                  <div className="tf-student-list" aria-busy="true">
                    {Array.from({ length: 3 }).map((_, index) => (
                      <div key={index} className="tf-student-skeleton">
                        <span className="tf-skel tf-skel-avatar" />
                        <span className="tf-skel tf-skel-line" />
                      </div>
                    ))}
                  </div>
                )}
                {!studentsLoading && !studentsError && (
                  studentResults.length === 0 ? (
                    <p className="tf-empty-inline">
                      {studentQuery ? 'No students match that search.' : 'No students are available in this school.'}
                    </p>
                  ) : (
                    <div
                      className="tf-student-list"
                      role="listbox"
                      aria-label="Student results"
                      aria-multiselectable="true"
                    >
                      {studentResults.map((student) => {
                        const eligibility = student.eligibility || { eligible: true };
                        const active = isPicked(student);
                        const blocked = eligibility.eligible === false;
                        return (
                          <button
                            key={student._id || student.studentId}
                            type="button"
                            role="option"
                            aria-selected={active}
                            aria-disabled={blocked || undefined}
                            className={`tf-student-option${active ? ' tf-student-option-active' : ''}${blocked ? ' tf-student-option-blocked' : ''}`}
                            onClick={() => toggleStudent(student)}
                          >
                            <span className={`tf-pick-box${active ? ' is-checked' : ''}`} aria-hidden="true">
                              {active && <Icon name="check" size={12} />}
                            </span>
                            <span className="tf-avatar-sm">
                              {initialsOf(student.name || `${student.firstName} ${student.lastName}`)}
                            </span>
                            <span className="tf-student-option-copy">
                              <span className="tf-student-option-name">
                                {student.name || `${student.firstName} ${student.lastName}`}
                              </span>
                              <span className="tf-student-option-meta">
                                {student.studentId} · {placementOf(student)}
                                {student.stream ? ` · ${student.stream}` : ''}
                                {student.status && student.status !== 'active' ? ` · ${student.status}` : ''}
                              </span>
                              {blocked && (
                                <span className="tf-student-option-blocked-text">
                                  <Icon name="alertTriangle" size={12} /> {eligibility.reason}
                                </span>
                              )}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )
                )}

                {selectedCount > 0 && (
                  <div className="tf-picked">
                    <div className="tf-picked-head">
                      <strong>Selected students ({selectedCount})</strong>
                      <button
                        type="button"
                        className="tf-link-btn"
                        onClick={() => { setSelectedStudents([]); setStepError(''); }}
                      >
                        Clear all
                      </button>
                    </div>
                    <ul className="tf-picked-list">
                      {selectedStudents.map((student) => (
                        <li key={student.studentId}>
                          <span className="tf-avatar-sm">{initialsOf(student.name)}</span>
                          <span className="tf-picked-copy">
                            <strong>{student.name}</strong>
                            <small>{student.studentId} · {placementOf(student)}</small>
                          </span>
                          <button
                            type="button"
                            className="tf-pick-remove"
                            onClick={() => removeStudent(student.studentId)}
                            aria-label={`Remove ${student.name} from selection`}
                          >
                            <Icon name="x" size={13} />
                          </button>
                        </li>
                      ))}
                    </ul>
                    {isBulk && (
                      <p className="tf-picked-note">
                        <Icon name="info" size={13} />
                        <span>All {selectedCount} students will share the same destination, reason and effective date. Each gets a separate request.</span>
                      </p>
                    )}
                  </div>
                )}
              </section>
            )}

            {step === 1 && (
              <section className="tf-wizard-panel" aria-labelledby="tf-step-destination">
                <div className="tf-wizard-heading">
                  <div>
                    <h3 id="tf-step-destination">Destination school</h3>
                    <p className="tf-muted">
                      {isBulk
                        ? `All ${selectedCount} selected students will be proposed for this receiving school.`
                        : 'Only active schools on the platform can receive a transfer. The destination must be different from your school.'}
                    </p>
                  </div>
                </div>
                <label className="tf-search">
                  <Icon name="search" size={16} />
                  <span className="tf-sr-only">Search destination schools</span>
                  <input
                    type="search"
                    value={destinationQuery}
                    onChange={(event) => setDestinationQuery(event.target.value)}
                    placeholder="School name, code or region…"
                    autoComplete="off"
                  />
                  {destinationQuery && (
                    <button
                      type="button"
                      className="tf-search-clear"
                      onClick={() => setDestinationQuery('')}
                      aria-label="Clear destination search"
                    >
                      <Icon name="x" size={12} />
                    </button>
                  )}
                </label>
                <div className="tf-school-list" role="listbox" aria-label="Destination schools">
                  {filteredDestinations.length === 0 ? (
                    <p className="tf-empty-inline">No active destination schools match that search.</p>
                  ) : filteredDestinations.map((school) => {
                    const active = String(selectedSchool?._id) === String(school._id);
                    return (
                      <button
                        key={school._id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={`tf-school-option${active ? ' tf-school-option-active' : ''}`}
                        onClick={() => { setSelectedSchool(school); setStepError(''); }}
                      >
                        <span className="tf-school-mark"><Icon name="building" size={17} /></span>
                        <span className="tf-school-option-copy">
                          <span className="tf-school-option-name">{school.name}</span>
                          <span className="tf-muted">
                            {school.code ? `${school.code}` : 'No school code'}
                            {school.location ? ` · ${school.location}` : ''}
                          </span>
                        </span>
                        <span className={`tf-pick-box${active ? ' is-checked' : ''}`} aria-hidden="true">
                          {active && <Icon name="check" size={12} />}
                        </span>
                      </button>
                    );
                  })}
                </div>

                {selectedSchool && (
                  <div className="tf-selected-card">
                    <div className="tf-selected-head">
                      <span className="tf-avatar tf-avatar-school"><Icon name="building" size={19} /></span>
                      <div>
                        <strong>{selectedSchool.name}</strong>
                        <div className="tf-muted">{selectedSchool.code || 'No school code'}</div>
                      </div>
                      <span className="tf-eligibility tf-eligibility-ok">
                        <Icon name="checkCircle" size={12} /> Eligible
                      </span>
                    </div>
                    <div className="tf-selected-grid">
                      <div><span>Location</span><strong>{selectedSchool.location || selectedSchool.region || '—'}</strong></div>
                      <div><span>School status</span><strong>Active</strong></div>
                      <div><span>Receiving transfers</span><strong>Yes</strong></div>
                    </div>
                  </div>
                )}
              </section>
            )}

            {step === 2 && (
              <section className="tf-wizard-panel" aria-labelledby="tf-step-details">
                <div className="tf-wizard-heading">
                  <div>
                    <h3 id="tf-step-details">Transfer details</h3>
                    <p className="tf-muted">
                      {isBulk
                        ? `These details apply to all ${selectedCount} requests. You can adjust individual requests after they are created, where allowed.`
                        : 'Explain why the student is transferring and when the move should take effect.'}
                    </p>
                  </div>
                </div>
                <div className="tf-field">
                  <label htmlFor="tf-reason">Transfer reason <span aria-hidden="true">*</span></label>
                  <select id="tf-reason" value={reasonCode} onChange={(event) => { setReasonCode(event.target.value); setStepError(''); }}>
                    <option value="">Choose a reason…</option>
                    {reasonOptions.map((reason) => (
                      <option key={reason.value} value={reason.value}>{reason.label}</option>
                    ))}
                  </select>
                </div>
                {reasonCode === 'other' && (
                  <div className="tf-field">
                    <label htmlFor="tf-reason-detail">Explain the reason <span aria-hidden="true">*</span></label>
                    <input
                      id="tf-reason-detail"
                      value={reasonDetail}
                      maxLength={300}
                      onChange={(event) => setReasonDetail(event.target.value)}
                      placeholder="Describe the policy or situation behind this transfer."
                    />
                    <span className="tf-field-hint">{reasonDetail.length}/300 characters</span>
                  </div>
                )}
                <div className="tf-field">
                  <label htmlFor="tf-effective">Effective date <span aria-hidden="true">*</span></label>
                  <input
                    id="tf-effective"
                    type="date"
                    min={todayISO()}
                    value={effectiveDate}
                    onChange={(event) => setEffectiveDate(event.target.value)}
                  />
                  <span className="tf-field-hint">
                    The intended move date. It does not bypass the director’s release or the receiving school’s decision.
                  </span>
                </div>
                <div className="tf-field">
                  <label htmlFor="tf-notes">Administrative notes</label>
                  <textarea
                    id="tf-notes"
                    rows={3}
                    maxLength={MAX_NOTES}
                    value={notes}
                    onChange={(event) => setNotes(event.target.value)}
                    placeholder="Optional context for the director and receiving school."
                  />
                  <span className="tf-field-hint">{notes.length}/{MAX_NOTES} characters</span>
                </div>
                <div className="tf-field">
                  <label htmlFor="tf-files">Supporting documents</label>
                  <input
                    id="tf-files"
                    ref={fileInputRef}
                    type="file"
                    multiple
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx"
                    onChange={addFiles}
                  />
                  <span className="tf-field-hint">
                    Optional. PDF, JPG, PNG, WEBP, DOC or DOCX · up to 10 MB each · {MAX_FILES} files maximum.
                    {isBulk ? ' Attached to each created request.' : ''}
                  </span>
                  {files.length > 0 && (
                    <ul className="tf-file-list">
                      {files.map((file, index) => (
                        <li key={`${file.name}-${index}`}>
                          <Icon name="file" size={14} />
                          <span>{file.name}</span>
                          <span className="tf-muted">{fileSize(file.size)}</span>
                          <button type="button" className="tf-icon-btn" onClick={() => removeFile(index)} aria-label={`Remove ${file.name}`}>
                            <Icon name="x" size={13} />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </section>
            )}

            {step === 3 && (
              <section className="tf-wizard-panel" aria-labelledby="tf-step-review">
                <div className="tf-wizard-heading">
                  <div>
                    <h3 id="tf-step-review">Review and submit</h3>
                    <p className="tf-muted">
                      {isBulk
                        ? `Confirm the shared details and the ${selectedCount} students below.`
                        : 'Confirm the request details before submitting.'}
                    </p>
                  </div>
                </div>

                {isBulk ? (
                  <>
                    <div className="tf-review-students">
                      <div className="tf-review-students-head">
                        <strong>{selectedCount} students selected</strong>
                        <span>Each student gets a separate transfer request.</span>
                      </div>
                      <ul className="tf-review-student-list">
                        {selectedStudents.map((student) => (
                          <li key={student.studentId}>
                            <span className="tf-avatar-sm">{initialsOf(student.name)}</span>
                            <span className="tf-review-student-copy">
                              <strong>{student.name}</strong>
                              <small>{student.studentId} · {placementOf(student)}{student.stream ? ` · ${student.stream}` : ''}</small>
                            </span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    <div className="tf-review-card">
                      <SummaryRow label="Origin school" value="Your school" />
                      <SummaryRow label="Destination school" value={`${selectedSchool?.name}${selectedSchool?.code ? ` (${selectedSchool.code})` : ''}`} />
                      <SummaryRow label="Reason" value={selectedReason?.label} />
                      {reasonCode === 'other' && <SummaryRow label="Reason detail" value={reasonDetail} />}
                      <SummaryRow label="Effective date" value={formatDate(effectiveDate)} />
                      <SummaryRow label="Initiating user" value={isDirector ? 'Director' : 'Registrar'} />
                      <SummaryRow label="Current workflow stage" value={isDirector ? 'Released to receiving school (each student)' : 'Awaiting director release (each student)'} />
                      <SummaryRow label="Supporting documents" value={files.length ? `${files.length} attached to each request` : 'None'} />
                      {notes && <SummaryRow label="Notes" value={notes} />}
                    </div>
                  </>
                ) : (
                  <div className="tf-review-card">
                    <SummaryRow label="Student" value={`${selectedStudents[0]?.name} (${selectedStudents[0]?.studentId})`} />
                    <SummaryRow label="Current placement" value={`${placementOf(selectedStudents[0])}${selectedStudents[0]?.stream ? ` · ${selectedStudents[0].stream}` : ''}`} />
                    <SummaryRow label="Origin school" value="Your school" />
                    <SummaryRow label="Destination school" value={`${selectedSchool?.name}${selectedSchool?.code ? ` (${selectedSchool.code})` : ''}`} />
                    <SummaryRow label="Reason" value={selectedReason?.label} />
                    {reasonCode === 'other' && <SummaryRow label="Reason detail" value={reasonDetail} />}
                    <SummaryRow label="Effective date" value={formatDate(effectiveDate)} />
                    <SummaryRow label="Initiating user" value={isDirector ? 'Director' : 'Registrar'} />
                    <SummaryRow label="Current workflow stage" value={isDirector ? 'Released to receiving school' : 'Awaiting director release'} />
                    <SummaryRow label="Supporting documents" value={files.length ? `${files.length} attached` : 'None'} />
                    {notes && <SummaryRow label="Notes" value={notes} />}
                  </div>
                )}

                <div className={`tf-consequence ${isDirector ? 'tf-consequence-warn' : 'tf-consequence-info'}`}>
                  <Icon name={isDirector ? 'alertTriangle' : 'info'} size={17} />
                  <div>
                    <strong>
                      {isDirector
                        ? (isBulk
                          ? `Submitting releases all ${selectedCount} students immediately.`
                          : 'Submitting releases the student immediately.')
                        : (isBulk
                          ? `Submitting does not release any of the ${selectedCount} students.`
                          : 'Submitting does not release the student.')}
                    </strong>
                    <p>
                      {isDirector
                        ? (isBulk
                          ? `The receiving school must still accept each student. No student is enrolled at the destination until that acceptance and the enrollment update succeed. Each request is recorded separately.`
                          : 'The receiving school must still accept. The student is not enrolled at the destination until that acceptance and the enrollment update succeed.')
                        : (isBulk
                          ? `Your director must review and release each of the ${selectedCount} requests. After release, the receiving school must accept before each student moves.`
                          : 'Your director must review and release this request. After release, the receiving school must accept before the student moves.')}
                    </p>
                  </div>
                </div>
              </section>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
