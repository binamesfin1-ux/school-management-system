import Icon from '../Icon';

function StatCard({ id, icon, label, value, hint, tone, active, onClick, unavailable }) {
  return (
    <button
      type="button"
      className={`tf-stat tf-stat-${tone}${active ? ' tf-stat-active' : ''}${unavailable ? ' tf-stat-unavailable' : ''}`}
      onClick={() => onClick(id)}
      aria-pressed={active}
      title={hint}
      disabled={unavailable}
    >
      <span className="tf-stat-icon"><Icon name={icon} size={17} /></span>
      <span className="tf-stat-value">{unavailable ? '—' : value}</span>
      <span className="tf-stat-label">{label}</span>
      <span className="tf-stat-hint">{hint}</span>
      <span className="tf-stat-arrow" aria-hidden="true"><Icon name="chevronRight" size={14} /></span>
    </button>
  );
}

export default function TransferOverviewCards({
  stats, loading, activeCard, onSelect, actionLabel = 'Needs action'
}) {
  if (loading && !stats) {
    return (
      <div className="tf-stats" aria-busy="true" aria-label="Loading transfer summary">
        {Array.from({ length: 5 }).map((_, index) => (
          <div key={index} className="tf-stat tf-stat-skeleton">
            <span className="tf-skel tf-skel-icon" />
            <span className="tf-skel tf-skel-value" />
            <span className="tf-skel tf-skel-line" />
          </div>
        ))}
      </div>
    );
  }

  const data = stats || {};
  const unavailable = !stats && !loading;
  const averageAvailable = data.averageProcessingDays != null && data.averageSampleSize > 0;

  return (
    <div className="tf-overview">
      <div className="tf-stats">
        <StatCard
          id="total" icon="history" label="Total Transfers" tone="neutral"
          value={data.total ?? 0} hint="All transfer records involving your school."
          active={activeCard === 'total'} onClick={onSelect} unavailable={unavailable}
        />
        <StatCard
          id="awaitingDirector" icon="clock" label="Awaiting Director Release" tone="amber"
          value={data.awaitingDirector ?? 0} hint="Registrar requests that need the source director’s decision."
          active={activeCard === 'awaitingDirector'} onClick={onSelect} unavailable={unavailable}
        />
        <StatCard
          id="awaitingReceiving" icon="send" label="Awaiting Receiving School" tone="blue"
          value={data.awaitingReceiving ?? 0} hint="Released or in receiving-school follow-up, including information requests and retryable failures."
          active={activeCard === 'awaitingReceiving'} onClick={onSelect} unavailable={unavailable}
        />
        <StatCard
          id="completed" icon="checkCircle" label="Completed Transfers" tone="green"
          value={data.completed ?? 0} hint="Receiving enrollment succeeded. Release alone is never counted here."
          active={activeCard === 'completed'} onClick={onSelect} unavailable={unavailable}
        />
        <StatCard
          id="actionRequired" icon="alertCircle" label={actionLabel} tone="danger"
          value={data.actionRequired ?? 0} hint="Requests that genuinely need a decision or information from you."
          active={activeCard === 'actionRequired'} onClick={onSelect} unavailable={unavailable}
        />
      </div>

      <div className="tf-stat-extras" aria-label="Additional transfer indicators">
        <button type="button" className="tf-extra" onClick={() => onSelect('rejected')} aria-pressed={activeCard === 'rejected'} disabled={unavailable}>
          <span>Rejected</span><strong>{unavailable ? '—' : (data.rejected ?? 0)}</strong>
        </button>
        <button type="button" className="tf-extra" onClick={() => onSelect('declined')} aria-pressed={activeCard === 'declined'} disabled={unavailable}>
          <span>Declined</span><strong>{unavailable ? '—' : (data.declined ?? 0)}</strong>
        </button>
        <button type="button" className="tf-extra" onClick={() => onSelect('cancelled')} aria-pressed={activeCard === 'cancelled'} disabled={unavailable}>
          <span>Cancelled</span><strong>{unavailable ? '—' : (data.cancelled ?? 0)}</strong>
        </button>
        <div className="tf-extra tf-extra-static">
          <span>Completed this year</span><strong>{unavailable ? '—' : (data.approvedThisYear ?? 0)}</strong>
        </div>
        <div className="tf-extra tf-extra-static">
          <span>Average processing time</span>
          <strong>{unavailable ? '—' : (averageAvailable ? `${data.averageProcessingDays} days` : 'Not yet available')}</strong>
        </div>
      </div>
    </div>
  );
}
