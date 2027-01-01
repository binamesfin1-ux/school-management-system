import Icon from '../Icon';
import { resultOverview, resultInsights } from './examUtils';

const TREND = {
  up: { icon: 'trend', label: 'Improving', tone: 'is-up' },
  down: { icon: 'activity', label: 'Slipping', tone: 'is-down' },
  flat: { icon: 'activity', label: 'Steady', tone: 'is-flat' },
  unknown: { icon: 'helpCircle', label: 'Not enough data', tone: 'is-unknown' }
};

// A read on the released results only. Nothing here is scored until a teacher
// releases it, so a paper that is still withheld never drags an average down.
export default function ExamInsights({ years = [], meta = {} }) {
  const overview = resultOverview(years, meta);
  const { subjects, best, focus, trend } = resultInsights(years);
  const trendMeta = TREND[trend.direction] || TREND.unknown;

  if (overview.releasedCount === 0) {
    return (
      <aside className="exam-insights" aria-label="Performance insights">
        <div className="exam-insights-head">
          <Icon name="sparkles" size={17} />
          <strong>Performance insights</strong>
        </div>
        <div className="exam-insight-block">
          <p className="exam-empty-hint">
            Insights appear once your teacher releases a result. Scores stay hidden
            until then, so nothing is averaged ahead of time.
          </p>
        </div>
      </aside>
    );
  }

  return (
    <aside className="exam-insights" aria-label="Performance insights">
      <div className="exam-insights-head">
        <Icon name="sparkles" size={17} />
        <strong>Performance insights</strong>
      </div>

      <div className="exam-insight-block">
        <div className="exam-insight-label">Average score</div>
        <div className="exam-insight-line">
          <strong>{overview.average != null ? `${overview.average}%` : '—'}</strong>
          <span className="exam-stat-accent" style={{ fontSize: 13 }}>{overview.releasedCount} released</span>
        </div>
        <div className="exam-insight-note">
          Across {overview.releasedCount} released paper{overview.releasedCount === 1 ? '' : 's'}
          {overview.pendingCount > 0 ? ` · ${overview.pendingCount} still withheld` : ''}.
        </div>
      </div>

      {overview.passRate != null && (
        <div className="exam-insight-block">
          <div className="exam-insight-label">Pass rate</div>
          <div className="exam-insight-line">
            <strong>{overview.passRate}%</strong>
            <span className="exam-stat-accent" style={{ fontSize: 13 }}>
              {overview.passedCount}/{overview.passedCount + overview.failedCount}
            </span>
          </div>
          <div className="exam-insight-note">
            {overview.passMark != null
              ? `Judged by your current pass mark of ${overview.passMark}%.`
              : 'Each paper is judged by the pass mark in force when it was sat.'}
          </div>
        </div>
      )}

      {subjects.length > 0 && (
        <div className="exam-insight-block">
          <div className="exam-insight-label">By subject</div>
          <div className="exam-subject-bars">
            {subjects.slice(0, 6).map((s) => (
              <div key={s.name} className="exam-subject-row exam-tone-blue">
                <span className="exam-subject-name" title={s.name}>{s.name}</span>
                <span className="exam-subject-pct">{s.average}%</span>
                <div className="exam-score-bar" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, s.average))}%` }} />
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {(best || focus) && (
        <div className="exam-insight-block">
          <div className="exam-insight-label">Where to aim next</div>
          {best && (
            <div className="exam-insight-note" style={{ marginTop: 0 }}>
              <Icon name="award" size={13} /> Strongest: <strong style={{ color: 'var(--text-main)' }}>{best.name}</strong> at {best.average}%.
            </div>
          )}
          {focus && (
            <div className="exam-insight-note" style={{ marginTop: 6 }}>
              <Icon name="alertCircle" size={13} /> Focus area: <strong style={{ color: 'var(--text-main)' }}>{focus.name}</strong> at {focus.average}%.
            </div>
          )}
        </div>
      )}

      <div className="exam-insight-block">
        <div className="exam-insight-label">Momentum</div>
        <span className={`exam-trend-pill ${trendMeta.tone}`}>
          <Icon name={trendMeta.icon} size={13} />
          {trend.direction === 'unknown'
            ? `Needs 4+ papers (${trend.sample})`
            : `${trendMeta.label} ${trend.delta > 0 ? '+' : ''}${trend.delta} pts`}
        </span>
        <div className="exam-insight-note">
          {trend.direction === 'unknown'
            ? 'A trend needs at least four released papers to mean anything.'
            : 'Comparing your earlier and later released papers.'}
        </div>
      </div>
    </aside>
  );
}
