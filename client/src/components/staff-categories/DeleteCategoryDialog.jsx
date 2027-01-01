import { useEffect, useState } from 'react';
import Icon from '../Icon';
import Modal from '../ui/Modal';

export default function DeleteCategoryDialog({ open, category, onClose, onDelete }) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setSaving(false);
    setError('');
  }, [open, category?._id]);

  const remove = async () => {
    if (!category) return;
    setSaving(true);
    setError('');
    try {
      await onDelete(category);
    } catch (err) {
      setError(err.response?.data?.error || 'The category could not be deleted.');
      setSaving(false);
    }
  };

  const memberCount = Number(category?.memberCount || 0);

  return (
    <Modal
      open={open}
      onClose={saving ? undefined : onClose}
      title="Delete staff category"
      maxWidth={520}
      label="Delete staff category"
    >
      <div className="sc-delete-dialog">
        <div className="sc-callout sc-callout-warn">
          <Icon name="alertTriangle" size={17} />
          <div>
            <strong>This removes an organisational group and its additional access.</strong>
            <p>The staff accounts themselves are not deleted, and their roles are not changed.</p>
          </div>
        </div>
        <dl className="sc-delete-summary">
          <div><dt>Category</dt><dd>{category?.name || '—'}</dd></div>
          <div><dt>Members unassigned</dt><dd>{memberCount}</dd></div>
          <div><dt>Additional capabilities removed</dt><dd>{(category?.permissions || []).length}</dd></div>
          <div><dt>Audit history</dt><dd>Kept</dd></div>
        </dl>
        <p className="sc-dialog-copy">
          Staff members will keep their role, their role permissions and any independently authorised access.
          Records that mention this category in the audit trail remain available to the director.
        </p>
        {error && <div className="error-text" role="alert">{error}</div>}
        <div className="sc-dialog-actions">
          <button type="button" className="btn btn-ghost" onClick={onClose} disabled={saving}>Cancel</button>
          <button type="button" className="btn btn-danger" onClick={remove} disabled={saving}>
            {saving ? 'Deleting…' : 'Delete category'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
