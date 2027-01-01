import Icon from '../Icon';

/**
 * The three non-data states every screen reaches: loading, empty and failed.
 *
 * Before this, each page hand-rolled a bare `<div className="spinner" />` or a
 * `<div className="empty">…</div>`, so the loading spinner had no label, and
 * empty screens were a line of grey text with no hint about why or what to do
 * next. These render the same `.spinner`/`.empty` primitives with a consistent
 * structure (icon, title, hint, optional action) so a screen sits the same
 * everywhere.
 */

export function Spinner({ label = 'Loading…', className = '' }) {
  return (
    <div className={`pad-state pad-loading ${className}`} role="status" aria-live="polite">
      <div className="spinner spinner-center" />
      {label && <div className="pad-state-label">{label}</div>}
    </div>
  );
}

export function EmptyState({ icon = 'inbox', title = 'Nothing here yet', hint, action }) {
  return (
    <div className="empty">
      <span className="empty-icon"><Icon name={icon} size={28} /></span>
      <div className="empty-title">{title}</div>
      {hint && <div className="empty-hint">{hint}</div>}
      {action}
    </div>
  );
}

export function ErrorState({ title = 'Something went wrong', message, onRetry }) {
  return (
    <div className="empty">
      <span className="empty-icon" style={{ color: 'var(--danger)' }}><Icon name="alertTriangle" size={28} /></span>
      <div className="empty-title">{title}</div>
      {message && <div className="empty-hint">{message}</div>}
      {onRetry && (
        <button type="button" className="btn btn-outline btn-sm" onClick={onRetry}>
          <Icon name="refresh" size={14} /> Try again
        </button>
      )}
    </div>
  );
}