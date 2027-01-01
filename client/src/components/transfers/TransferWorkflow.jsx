import Icon from '../Icon';
import { WORKFLOW_STAGES, stageState, statusMeta } from './transferUtils';

// Horizontal on wide screens, vertical on narrow ones (CSS). When a status is
// supplied every stage is explicitly marked done / current / error / stopped so
// screen readers get the same story as the colour.
export default function TransferWorkflow({ status, transfer, compact = false, title = 'Transfer workflow' }) {
  const effectiveStatus = status || transfer?.status || '';
  const meta = effectiveStatus ? statusMeta(effectiveStatus) : null;
  return (
    <section className={`tf-workflow${compact ? ' tf-workflow-compact' : ''}`} aria-label={title}>
      <ol className="tf-workflow-steps">
        {WORKFLOW_STAGES.map((stage, index) => {
          const state = effectiveStatus ? stageState(effectiveStatus, index, transfer) : 'neutral';
          return (
            <li key={stage.key} className={`tf-workflow-step tf-workflow-${state}`}>
              <span className="tf-workflow-marker" aria-hidden="true">
                {state === 'done' ? <Icon name="check" size={13} />
                  : state === 'error' ? <Icon name="alert" size={13} />
                    : state === 'stopped' ? <Icon name="x" size={13} />
                      : index + 1}
              </span>
              <span className="tf-workflow-copy">
                <span className="tf-workflow-label">
                  {stage.label}
                  <span className="tf-sr-only">
                    {state === 'done' ? ' — completed' : state === 'current' ? ' — current stage' : state === 'error' ? ' — needs attention' : state === 'stopped' ? ' — stopped' : ' — not reached'}
                  </span>
                </span>
                {!compact && <span className="tf-workflow-hint">{stage.hint}</span>}
              </span>
            </li>
          );
        })}
      </ol>
      {meta && (
        <p className="tf-workflow-note">
          <Icon name={meta.icon} size={14} />
          <span>{meta.description}</span>
        </p>
      )}
    </section>
  );
}
