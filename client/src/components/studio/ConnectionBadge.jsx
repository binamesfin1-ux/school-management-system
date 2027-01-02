import { statusMeta, TONE_VAR } from './studioUtils';

// Compact connection indicator for the AI composer. It is a small status pill
// instead of a header card and doubles as the "check again" button.
export default function ConnectionBadge({ status, checking = false, requestFailed = false, onRetry }) {
  const meta = statusMeta(status, { checking, requestFailed });
  const tone = TONE_VAR[meta.tone] || 'var(--text-muted)';
  const label = meta.label || 'Connecting…';
  return (
    <button
      type="button"
      className={`ai-conn ai-conn-${meta.tone}`}
      onClick={onRetry}
      title={`${meta.label} — ${meta.detail} Click to check again.`}
      aria-label={`AI connection: ${meta.label}. Check again.`}
      aria-live="polite"
    >
      <span className="ai-conn-dot" style={{ background: tone }} />
      <span className="ai-conn-label">{label}</span>
    </button>
  );
}
