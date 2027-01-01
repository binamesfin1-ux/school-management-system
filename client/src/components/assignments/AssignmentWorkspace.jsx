import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import api, { assetUrl } from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import {
  asDate,
  deadlineInfo,
  fileTypeLabel,
  formatDateTime,
  formatFileSize,
  isLateSubmission,
  isReturned,
  isSubmitted,
  scorePercent,
  tutorLink
} from '../../pages/student/assignmentUtils';

const ALLOWED_FILES = '.pdf,.doc,.docx,.ppt,.pptx,.xls,.xlsx,.txt,.zip,.jpg,.jpeg,.png,.webp,.gif';
const MAX_TEXT = 20000;
const MAX_FILE_MB = 20;

export default function AssignmentWorkspace({ assignment, open, onClose, onSaved, onSubmitted }) {
  const [content, setContent] = useState('');
  const [file, setFile] = useState(null);
  const [removeDraftFile, setRemoveDraftFile] = useState(false);
  const [localDraft, setLocalDraft] = useState(null);
  const [localSubmission, setLocalSubmission] = useState(null);
  const [saveState, setSaveState] = useState('idle');
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const fileInput = useRef(null);
  const errorRef = useRef(null);

  useEffect(() => {
    if (!open || !assignment) return;
    setContent(assignment.submission?.content || assignment.draft?.content || '');
    setFile(null);
    setRemoveDraftFile(false);
    setLocalDraft(null);
    setLocalSubmission(assignment.submission || null);
    setSaveState('idle');
    setSaving(false);
    setSubmitting(false);
    setConfirming(false);
    setProgress(0);
    setError('');
    setSuccess('');
    if (fileInput.current) fileInput.current.value = '';
  }, [assignment?._id, open]);

  const submission = localSubmission || assignment?.submission || null;
  const draft = localDraft || assignment?.draft || null;
  const submitted = isSubmitted({ submission });
  const graded = isReturned({ submission });
  const late = isLateSubmission({ ...assignment, submission });
  const percent = scorePercent({ ...assignment, submission });
  const deadline = deadlineInfo(assignment);
  const dueDate = asDate(assignment?.dueDate);
  const lateIfSubmittedNow = Boolean(dueDate && dueDate.getTime() < Date.now());
  const hasDraftFile = Boolean(draft?.fileName && !removeDraftFile);
  const hasAttachment = Boolean(file || hasDraftFile);
  const hasWork = Boolean(content.trim() || hasAttachment);

  function markDirty() {
    setSuccess('');
    if (saveState !== 'saving') setSaveState('dirty');
  }

  function requestClose() {
    // Do not close on top of an in-flight submission: the server may accept it
    // and the page must receive the resulting submission record.
    if (submitting) return;
    const mayLoseWork = !submitted && (saveState === 'dirty' || saveState === 'error') && hasWork;
    if (mayLoseWork && !window.confirm('You have unsaved work. Close the workspace without saving a draft?')) return;
    onClose?.();
  }

  function chooseFile(event) {
    const next = event.target.files?.[0] || null;
    if (next && next.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`That file is larger than ${MAX_FILE_MB} MB. Choose a smaller file.`);
      setFile(null);
      event.target.value = '';
      return;
    }
    setFile(next);
    if (next) setRemoveDraftFile(false);
    setError('');
    markDirty();
  }

  function clearSelectedFile() {
    setFile(null);
    if (fileInput.current) fileInput.current.value = '';
    markDirty();
  }

  function prepareForm() {
    const form = new FormData();
    form.append('content', content);
    if (file) form.append('file', file);
    if (removeDraftFile) form.append('removeFile', 'true');
    return form;
  }

  async function saveDraft() {
    if (!hasWork || saving || submitting) return;
    setSaving(true);
    setError('');
    setSaveState('saving');
    setProgress(0);
    try {
      const res = await api.patch(`/features/assignments/${assignment._id}/draft`, prepareForm(), {
        // The shared axios instance defaults to application/json. Without this
        // override axios converts FormData to JSON and the file would vanish.
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (event) => {
          if (event.total) setProgress(Math.round((event.loaded / event.total) * 100));
        }
      });
      setLocalDraft(res.data.draft);
      setFile(null);
      setRemoveDraftFile(false);
      if (fileInput.current) fileInput.current.value = '';
      setSaveState('saved');
      setSuccess('Draft saved. It remains private to you until you submit.');
      onSaved?.(assignment._id, res.data.draft);
    } catch (err) {
      setSaveState('error');
      setError(err.response?.data?.error || 'Your draft could not be saved. Your work is still here — try again.');
      setTimeout(() => errorRef.current?.focus(), 0);
    } finally {
      setSaving(false);
      setProgress(0);
    }
  }

  async function submitAssignment() {
    if (!hasWork || submitting || saving) return;
    setSubmitting(true);
    setError('');
    setSuccess('');
    setProgress(0);
    try {
      const res = await api.post(`/features/assignments/${assignment._id}/submit`, prepareForm(), {
        headers: { 'Content-Type': 'multipart/form-data' },
        onUploadProgress: (event) => {
          if (event.total) setProgress(Math.round((event.loaded / event.total) * 100));
        }
      });
      setLocalSubmission(res.data.submission || null);
      setLocalDraft(null);
      setConfirming(false);
      setSaveState('idle');
      setSuccess('Assignment submitted successfully.');
      onSubmitted?.(assignment._id, res.data.submission, res.data.assignment);
    } catch (err) {
      setError(err.response?.data?.error || 'The submission did not reach the server. Your work has not been lost — try again.');
      setTimeout(() => errorRef.current?.focus(), 0);
    } finally {
      setSubmitting(false);
      setProgress(0);
    }
  }

  if (!assignment) return null;

  const subject = assignment.subjectName || 'General';
  const explainPrompt = `Help me understand this assignment. Subject: ${subject}. Assignment: ${assignment.title}. Instructions: ${String(assignment.description || '').slice(0, 400)}`;
  const planPrompt = `Help me break this assignment into a realistic study plan. Subject: ${subject}. Assignment: ${assignment.title}. Deadline: ${assignment.dueDate ? formatDateTime(assignment.dueDate) : 'none'}. Instructions: ${String(assignment.description || '').slice(0, 400)}`;

  return (
    <Modal
      open={open}
      onClose={requestClose}
      title="Assignment workspace"
      label={`${assignment.title} assignment workspace`}
      maxWidth={980}
      zIndex={1000}
    >
      <div className="ac-work">
        <header className="ac-work-head">
          <div>
            <div className="ac-eyebrow">{subject} · Grade {assignment.gradeLevel || 'All'}</div>
            <h2 className="ac-work-title">{assignment.title}</h2>
            <div className="ac-work-byline">
              {assignment.assignedByName && <span><Icon name="user" size={14} /> {assignment.assignedByName}</span>}
              <span className={`ac-deadline ac-deadline-${deadline.tone}`}>
                <Icon name="calendar" size={14} /> {deadline.detail}
              </span>
            </div>
          </div>
          <div className="ac-work-badges">
            <span className={`ac-status ac-status-${submitted ? (graded ? 'green' : 'blue') : (draft ? 'amber' : 'gray')}`}>
              {graded ? 'Feedback ready' : submitted ? 'Awaiting review' : draft ? 'Draft saved' : 'Not started'}
            </span>
            {late && <span className="ac-tag ac-tag-warning">Submitted late</span>}
          </div>
        </header>

        <ol className="ac-steps" aria-label="Assignment progress">
          {[
            { label: 'Assigned', done: true },
            { label: 'In progress', done: Boolean(draft || submitted) },
            { label: 'Submitted', done: submitted },
            { label: 'Feedback', done: graded }
          ].map((step, index) => (
            <li key={step.label} className={step.done ? 'is-done' : ''}>
              <span className="ac-step-dot">{step.done ? <Icon name="checkCircle" size={13} /> : index + 1}</span>
              <span>{step.label}</span>
            </li>
          ))}
        </ol>

        {error && (
          <div className="ac-alert ac-alert-danger" role="alert" tabIndex={-1} ref={errorRef}>
            <Icon name="alertCircle" size={17} />
            <span>{error}</span>
          </div>
        )}
        {success && (
          <div className="ac-alert ac-alert-success" role="status">
            <Icon name="checkCircle" size={17} />
            <span>{success}</span>
          </div>
        )}

        <section className="ac-work-section" aria-labelledby="ac-instructions">
          <div className="ac-section-label" id="ac-instructions">Instructions</div>
          {assignment.description
            ? <div className="ac-instructions">{assignment.description}</div>
            : <p className="ac-muted-copy">No extra instructions were provided. Open the attached brief, if there is one.</p>}
          <div className="ac-meta-grid">
            <div><span>Due</span><strong>{assignment.dueDate ? formatDateTime(assignment.dueDate) : 'No deadline'}</strong></div>
            <div><span>Maximum score</span><strong>{assignment.maxScore} points</strong></div>
            <div><span>Submission</span><strong>Text and one file</strong></div>
            <div><span>Published</span><strong>{formatDateTime(assignment.publishedAt || assignment.createdAt)}</strong></div>
          </div>
          {assignment.fileName && (
            <div className="ac-attachment-row">
              <span className="ac-file-badge">{fileTypeLabel(assignment.fileName)}</span>
              <div>
                <strong>{assignment.fileName}</strong>
                <div className="ac-file-meta">
                  {assignment.fileSize ? formatFileSize(assignment.fileSize) : 'Teacher attachment'}
                </div>
              </div>
              <a className="btn btn-outline btn-sm" href={assetUrl(assignment.attachmentUrl)}>
                <Icon name="download" size={14} /> Download
              </a>
            </div>
          )}
          <p className="ac-policy-note">
            {lateIfSubmittedNow
              ? 'The deadline has passed. This workflow accepts late work and records it as late for your teacher.'
              : 'You can submit text, one file, or both. After a successful submission, this workflow does not allow a replacement.'}
          </p>
          <div className="ac-ai-row">
            <span className="ac-ai-label"><Icon name="sparkles" size={14} /> BnexusAI study help</span>
            <Link className="ac-text-link" to={tutorLink(assignment, explainPrompt)}>Explain this task</Link>
            <Link className="ac-text-link" to={tutorLink(assignment, planPrompt)}>Build a study plan</Link>
          </div>
        </section>

        {submitted ? (
          <section className="ac-work-section" aria-labelledby="ac-submission">
            <div className="ac-section-label" id="ac-submission">Your submission</div>
            <div className={`ac-receipt ${graded ? 'is-graded' : ''}`}>
              <div className="ac-receipt-icon"><Icon name={graded ? 'award' : 'checkCircle'} size={22} /></div>
              <div>
                <strong>{graded ? 'Graded and returned' : 'Submitted — awaiting teacher review'}</strong>
                <p>
                  Submitted {formatDateTime(submission?.submittedAt)}
                  {late ? ' · recorded as late' : ''}
                </p>
                <p className="ac-receipt-ref">Reference {String(submission?._id || '').slice(-8).toUpperCase()}</p>
              </div>
            </div>

            {graded && (
              <div className="ac-grade-panel">
                <div className="ac-score">
                  <span className="ac-score-value">{submission.score ?? '—'}</span>
                  <span className="ac-score-max">/ {assignment.maxScore}</span>
                  {percent != null && <span className="ac-score-percent">{percent}%</span>}
                </div>
                <div className="ac-feedback">
                  <div className="ac-section-label">Teacher feedback</div>
                  {submission.feedback
                    ? <div className="ac-feedback-copy">{submission.feedback}</div>
                    : <p className="ac-muted-copy">Your teacher returned this work without written feedback.</p>}
                  {submission.gradedAt && <div className="ac-file-meta">Released {formatDateTime(submission.gradedAt)}</div>}
                </div>
              </div>
            )}

            {submission?.content && (
              <div className="ac-submitted-answer">
                <div className="ac-section-label">Text response</div>
                <div className="ac-instructions">{submission.content}</div>
              </div>
            )}

            {submission?.fileName && (
              <div className="ac-attachment-row">
                <span className="ac-file-badge">{fileTypeLabel(submission.fileName)}</span>
                <div>
                  <strong>{submission.fileName}</strong>
                  <div className="ac-file-meta">{submission.fileSize ? formatFileSize(submission.fileSize) : 'Submitted file'}</div>
                </div>
                <a className="btn btn-outline btn-sm" href={assetUrl(submission.attachmentUrl)}>
                  <Icon name="download" size={14} /> Download
                </a>
              </div>
            )}

            <div className="ac-work-actions">
              <button type="button" className="btn btn-primary" onClick={onClose}>Done</button>
              <Link className="btn btn-ghost" to={tutorLink(assignment, `Review the topic of this assignment with me: ${assignment.title}.`)}>
                <Icon name="sparkles" size={15} /> Review with BnexusAI
              </Link>
            </div>
          </section>
        ) : (
          <section className="ac-work-section" aria-labelledby="ac-your-work">
            <div className="ac-section-label" id="ac-your-work">Your work</div>

            {confirming ? (
              <div className="ac-confirm" role="region" aria-label="Confirm submission">
                <div className="ac-confirm-head">
                  <Icon name="send" size={20} />
                  <div>
                    <h3>Ready to submit?</h3>
                    <p>Check what will be sent to {assignment.assignedByName || 'your teacher'}.</p>
                  </div>
                </div>
                <dl className="ac-confirm-list">
                  <div><dt>Assignment</dt><dd>{assignment.title}</dd></div>
                  <div><dt>Text response</dt><dd>{content.trim() ? `${content.trim().length.toLocaleString()} characters` : 'None'}</dd></div>
                  <div><dt>File</dt><dd>{file ? file.name : hasDraftFile ? draft.fileName : 'None'}</dd></div>
                  <div><dt>Deadline</dt><dd>{assignment.dueDate ? formatDateTime(assignment.dueDate) : 'No deadline'}</dd></div>
                </dl>
                {lateIfSubmittedNow && (
                  <div className="ac-alert ac-alert-warning">
                    <Icon name="alertCircle" size={17} />
                    <span>This submission will be recorded as late because the deadline has passed.</span>
                  </div>
                )}
                <p className="ac-policy-note">
                  This is final in the current workflow. Once the server accepts it, the submission cannot be replaced here.
                </p>
                {progress > 0 && (
                  <div className="ac-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label="Submission upload progress">
                    <span style={{ width: `${progress}%` }} />
                  </div>
                )}
                <div className="ac-work-actions">
                  <button type="button" className="btn btn-success" onClick={submitAssignment} disabled={submitting}>
                    {submitting ? 'Submitting…' : 'Confirm submission'}
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={() => setConfirming(false)} disabled={submitting}>
                    Keep editing
                  </button>
                </div>
              </div>
            ) : (
              <>
                <label className="ac-field-label" htmlFor="ac-response">Text response</label>
                <textarea
                  id="ac-response"
                  className="ac-textarea"
                  rows={9}
                  maxLength={MAX_TEXT}
                  value={content}
                  onChange={(e) => { setContent(e.target.value); markDirty(); }}
                  placeholder="Write your response here. You can also attach a file, or submit only a file."
                />
                <div className="ac-field-foot">
                  <span>{content.length.toLocaleString()} / {MAX_TEXT.toLocaleString()} characters</span>
                  {saveState === 'saved' && <span className="ac-save-ok"><Icon name="checkCircle" size={13} /> Draft saved</span>}
                  {saveState === 'saving' && <span>Saving draft…</span>}
                  {saveState === 'dirty' && <span>Unsaved changes</span>}
                  {draft?.updatedAt && saveState === 'idle' && <span>Last draft saved {formatDateTime(draft.updatedAt)}</span>}
                </div>

                <label className="ac-field-label" htmlFor="ac-file">File attachment <span>optional · max {MAX_FILE_MB} MB</span></label>
                <input
                  id="ac-file"
                  ref={fileInput}
                  type="file"
                  accept={ALLOWED_FILES}
                  onChange={chooseFile}
                  className="ac-file-input"
                />

                {file && (
                  <div className="ac-attachment-row is-selected">
                    <span className="ac-file-badge">{fileTypeLabel(file.name)}</span>
                    <div>
                      <strong>{file.name}</strong>
                      <div className="ac-file-meta">{formatFileSize(file.size)} · ready to upload</div>
                    </div>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={clearSelectedFile}>Remove</button>
                  </div>
                )}

                {!file && draft?.fileName && !removeDraftFile && (
                  <div className="ac-attachment-row">
                    <span className="ac-file-badge">{fileTypeLabel(draft.fileName)}</span>
                    <div>
                      <strong>{draft.fileName}</strong>
                      <div className="ac-file-meta">{draft.fileSize ? formatFileSize(draft.fileSize) : 'Saved draft file'}</div>
                    </div>
                    <a className="btn btn-outline btn-sm" href={assetUrl(draft.attachmentUrl)}>Download</a>
                    <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setRemoveDraftFile(true); markDirty(); }}>
                      Remove
                    </button>
                  </div>
                )}

                {removeDraftFile && (
                  <p className="ac-muted-copy">
                    The saved draft file will be removed when you save or submit.
                    <button type="button" className="ac-text-link as-button" onClick={() => { setRemoveDraftFile(false); markDirty(); }}>
                      Undo
                    </button>
                  </p>
                )}

                <p className="ac-policy-note">
                  Drafts are private to you. They are not visible to your teacher and are not a submission.
                </p>

                {progress > 0 && (
                  <div className="ac-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress} aria-label="Upload progress">
                    <span style={{ width: `${progress}%` }} />
                  </div>
                )}

                <div className="ac-work-actions">
                  <button type="button" className="btn btn-outline" onClick={saveDraft} disabled={!hasWork || saving || submitting}>
                    {saving ? 'Saving…' : 'Save draft'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() => setConfirming(true)}
                    disabled={!hasWork || saving || submitting}
                  >
                    Submit assignment <Icon name="arrowRight" size={15} />
                  </button>
                  <button type="button" className="btn btn-ghost" onClick={requestClose}>Close</button>
                </div>
                {!hasWork && <p className="ac-field-hint">Add a response or a file before saving or submitting.</p>}
              </>
            )}
          </section>
        )}
      </div>
    </Modal>
  );
}
