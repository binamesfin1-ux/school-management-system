import { statusMeta } from '../../pages/student/leaveUtils';

export default function LeaveStatusBadge({ status, compact = false }) {
  const meta = statusMeta(status);
  return (
    <span className={`lv-status lv-status-${meta.tone}${compact ? ' lv-status-compact' : ''}`}>
      <span className="lv-status-dot" aria-hidden="true" />
      {compact ? meta.shortLabel : meta.label}
    </span>
  );
}
