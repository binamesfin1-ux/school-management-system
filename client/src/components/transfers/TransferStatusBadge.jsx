import Icon from '../Icon';
import { statusMeta } from './transferUtils';

// Status is never communicated by colour alone: the label is always present,
// and the role="status" wrapper announces changes to assistive technology.
export default function TransferStatusBadge({ status, size = 'md', withIcon = true, showDescription = false }) {
  const meta = statusMeta(status);
  return (
    <span className={`tf-badge tf-badge-${meta.tone} tf-badge-${size}`} title={meta.description || meta.label}>
      {withIcon && <Icon name={meta.icon} size={size === 'sm' ? 12 : 13} aria-hidden="true" />}
      <span>{meta.label}</span>
      {showDescription && meta.description && (
        <span className="tf-badge-description">{meta.description}</span>
      )}
    </span>
  );
}
