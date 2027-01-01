import Modal from '../../../components/ui/Modal';

// A small confirmation surface shared by the Settings panels. Keeping it here
// instead of calling window.confirm means the wording, tone and button order are
// the same for logo removal, subject-policy changes and criterion deletion.
export default function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'primary',
  busy = false,
  onConfirm,
  onCancel
}) {
  return (
    <Modal open={open} title={title} onClose={busy ? undefined : onCancel} size="sm">
      <div className="set-confirm-body">{children}</div>
      <div className="set-confirm-actions">
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
          {cancelLabel}
        </button>
        <button
          type="button"
          className={`btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}`}
          disabled={busy}
          onClick={onConfirm}
        >
          {busy ? 'Working…' : confirmLabel}
        </button>
      </div>
    </Modal>
  );
}
