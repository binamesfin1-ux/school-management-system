import { useEffect, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import { formatDate, reasonText } from './transferUtils';

const COPY = {
  release: {
    title: 'Release Student for Transfer?',
    confirm: 'Release Student',
    tone: 'primary',
    intro: 'You are releasing this student to the receiving school. The transfer is not complete yet.',
    requireNote: false,
    noteLabel: 'Release note (optional)'
  },
  reject: {
    title: 'Reject Transfer Request?',
    confirm: 'Reject Request',
    tone: 'danger',
    intro: 'The request will be closed and the student stays enrolled at your school. The decision is recorded.',
    requireNote: true,
    noteLabel: 'Reason for rejection'
  },
  accept: {
    title: 'Accept This Transfer?',
    confirm: 'Accept Transfer',
    tone: 'primary',
    intro: 'Accepting creates the receiving enrollment immediately. The transfer only becomes complete if that enrollment update succeeds.',
    requireNote: false,
    noteLabel: 'Acceptance note (optional)'
  },
  decline: {
    title: 'Decline This Transfer?',
    confirm: 'Decline Transfer',
    tone: 'danger',
    intro: 'The student stays enrolled at the sending school. A reason is required and is recorded in the transfer timeline.',
    requireNote: true,
    noteLabel: 'Reason for declining'
  },
  cancel: {
    title: 'Cancel This Transfer?',
    confirm: 'Cancel Transfer',
    tone: 'danger',
    intro: 'The request will be withdrawn. The record and its earlier decisions are kept; this cannot be undone.',
    requireNote: true,
    noteLabel: 'Cancellation reason'
  },
  requestInfo: {
    title: 'Request More Information',
    confirm: 'Send Request',
    tone: 'primary',
    intro: 'The transfer stays active and nothing moves. The sending school will see your question in the timeline.',
    requireNote: true,
    noteLabel: 'What information is needed?'
  },
  respondInfo: {
    title: 'Provide Requested Information',
    confirm: 'Send Information',
    tone: 'primary',
    intro: 'This answers the receiving school’s question and returns the transfer to their decision queue. It does not release or accept anything.',
    requireNote: true,
    noteLabel: 'Information for the receiving school'
  },
  retry: {
    title: 'Retry Enrollment Update?',
    confirm: 'Retry Enrollment',
    tone: 'primary',
    intro: 'Only retry after resolving the cause. The system re-reads the current server state before attempting the move again.',
    requireNote: false,
    noteLabel: ''
  }
};

export default function TransferActionDialog({
  action, open, onClose, onConfirm, busy = false, error = ''
}) {
  const kind = action?.kind || '';
  const transfer = action?.transfer || null;
  const copy = COPY[kind] || COPY.release;
  const [note, setNote] = useState('');
  const [localError, setLocalError] = useState('');

  useEffect(() => {
    if (open) {
      setNote('');
      setLocalError('');
    }
  }, [open, kind]);

  const submit = () => {
    if (copy.requireNote && note.trim().length < 3) {
      setLocalError(kind === 'cancel' ? 'Enter a cancellation reason.' : 'Enter a short explanation.');
      return;
    }
    setLocalError('');
    onConfirm?.({
      kind,
      notes: note.trim(),
      reason: note.trim()
    });
  };

  const message = localError || error;
  const title = copy.title;
  const otherSide = action?.otherSchoolName || '';
  const direction = kind === 'accept' || kind === 'decline' || kind === 'retry' || kind === 'requestInfo'
    ? `${transfer?.sourceSchoolName || 'The sending school'} → ${transfer?.destinationSchoolName || 'your school'}`
    : `${transfer?.sourceSchoolName || 'Your school'} → ${transfer?.destinationSchoolName || 'the receiving school'}`;

  return (
    <Modal
      open={open}
      onClose={() => { if (!busy) onClose?.(); }}
      title={title}
      maxWidth={580}
      footer={(
        <div className="tf-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={busy}>Keep as is</button>
          <button
            type="button"
            className={`btn ${copy.tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
            onClick={submit}
            disabled={busy}
          >
            {busy ? 'Working…' : copy.confirm}
          </button>
        </div>
      )}
      label={title}
    >
      <div className={`tf-dialog tf-dialog-${copy.tone}`}>
        <div className="tf-dialog-intro">
          <Icon name={copy.tone === 'danger' ? 'alertTriangle' : 'info'} size={19} />
          <p>{copy.intro}</p>
        </div>

        {transfer && (
          <div className="tf-dialog-summary">
            <div className="tf-dialog-student">
              <strong>{transfer.studentName}</strong>
              <span>{transfer.studentId} · {transfer.grade != null ? `Grade ${transfer.grade}` : 'Grade not recorded'}{transfer.section ? `, Section ${transfer.section}` : ''}</span>
            </div>
            <dl>
              <div><dt>Route</dt><dd>{direction}</dd></div>
              <div><dt>Reason</dt><dd>{reasonText(transfer)}</dd></div>
              <div><dt>Effective date</dt><dd>{formatDate(transfer.effectiveDate)}</dd></div>
              <div><dt>Reference</dt><dd>{transfer.reference || '—'}</dd></div>
            </dl>
          </div>
        )}

        {(kind === 'release' || kind === 'accept') && (
          <div className="tf-dialog-consequences">
            <h4>What changes now</h4>
            <ul>
              {kind === 'release' ? (
                <>
                  <li>The receiving school is notified and its registrar can now decide.</li>
                  <li>The student remains enrolled at the origin until the receiving school accepts.</li>
                  <li>The transfer is <strong>not complete</strong> yet.</li>
                </>
              ) : (
                <>
                  <li>The student’s receiving enrollment is created or activated.</li>
                  <li>Personal, attendance and conduct records move according to school policy.</li>
                  <li>Marks and curriculum records remain archived at the origin.</li>
                  <li>Completion is recorded only after the enrollment update succeeds.</li>
                </>
              )}
            </ul>
          </div>
        )}

        {kind === 'retry' && transfer?.processingError && (
          <div className="tf-dialog-error">
            <strong>Last processing error</strong>
            <p>{transfer.processingError}</p>
          </div>
        )}

        {copy.requireNote || copy.noteLabel ? (
          <div className="tf-field">
            <label htmlFor="tf-dialog-note">
              {copy.noteLabel} {copy.requireNote && <span aria-hidden="true">*</span>}
            </label>
            <textarea
              id="tf-dialog-note"
              rows={3}
              maxLength={500}
              value={note}
              onChange={(event) => setNote(event.target.value)}
              placeholder={copy.requireNote ? 'Explain the decision for the audit record.' : 'Optional note for the audit record.'}
            />
            <span className="tf-field-hint">{note.length}/500 characters</span>
          </div>
        ) : null}

        {otherSide && <p className="tf-muted">{otherSide}</p>}
        {message && <div className="tf-inline-error" role="alert">{message}</div>}
      </div>
    </Modal>
  );
}
