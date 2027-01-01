import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../Icon';
import {
  STATUS_ORDER, buildTrend, formatRange, previousPeriodLabel, statusMeta
} from './attendanceUtils';

function pct(part, total) {
  return total > 0 ? Math.round((part / total) * 100) : 0;
}

function TrendChart({ trend }) {
  const points = trend.points || [];
  if (points.length < 2) {
    return (
      <div className="att-trend-empty">
        <Icon name="trend" size={18} />
        <span>
          There is not enough recorded history in this period to draw a reliable trend yet.
        </span>
      </div>
    );
  }

  const W = 320;
  const H = 118;
  const padL = 34;
  const padR = 10;
  const padT = 10;
  const padB = 26;
  const innerW = W - padL - padR;
  const innerH = H - padT - padB;
  const step = points.length > 1 ? innerW / (points.length - 1) : 0;
  const x = (i) => padL + i * step;
  const y = (rate) => padT + innerH - (Math.max(0, Math.min(100, rate)) / 100) * innerH;
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.rate).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${(padT + innerH).toFixed(1)} L${padL},${(padT + innerH).toFixed(1)} Z`;
  const first = points[0];
  const last = points[points.length - 1];
  const change = last.rate - first.rate;
  const description = `Attendance rate trend with ${points.length} recorded periods. First ${first.label}: ${first.rate}%. Latest ${last.label}: ${last.rate}%.`;

  return (
    <div className="att-trend">
      <svg
        className="att-trend-svg"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={description}
      >
        {[100, 50, 0].map((tick) => (
          <g key={tick}>
            <line
              x1={padL} x2={W - padR} y1={y(tick)} y2={y(tick)}
              className={tick === 0 ? 'att-trend-baseline' : 'att-trend-grid'}
            />
            <text x={padL - 7} y={y(tick) + 3} textAnchor="end" className="att-trend-axis">
              {tick}%
            </text>
          </g>
        ))}
        <path d={area} className="att-trend-area" />
        <path d={line} className="att-trend-line" />
        {points.map((p, i) => (
          <g key={p.key}>
            <circle cx={x(i)} cy={y(p.rate)} r="3.2" className="att-trend-dot">
              <title>{`${p.label}: ${p.rate}% (${p.attended}/${p.total})`}</title>
            </circle>
          </g>
        ))}
      </svg>
      <div className="att-trend-foot">
        <span>{first.label}</span>
        <span className="att-trend-change">
          {change === 0 ? 'No change' : `${change > 0 ? '+' : ''}${change} pts`}
          <span className="att-trend-mode"> · {trend.mode === 'day' ? 'daily' : trend.mode === 'week' ? 'weekly' : 'monthly'}</span>
        </span>
        <span>{last.label}</span>
      </div>
    </div>
  );
}

export default function AttendanceInsights({ summary, previous, records, range, meta }) {
  const counts = summary || {};
  const total = counts.total || 0;
  const rate = counts.attendanceRate;
  const trend = useMemo(() => buildTrend(records, range.from, range.to), [records, range.from, range.to]);

  const mix = STATUS_ORDER
    .map((status) => ({ status, meta: statusMeta(status), count: counts[status] || 0 }))
    .filter(row => row.count > 0);

  const comparison = useMemo(() => {
    if (total === 0) {
      return { tone: 'muted', text: 'There is no recorded attendance in this period to compare yet.' };
    }
    if (previous?.attendanceRate == null) {
      return {
        tone: 'muted',
        text: 'No records exist for the previous comparable period, so there is nothing to compare yet.'
      };
    }
    const delta = rate - previous.attendanceRate;
    const label = previousPeriodLabel(previous);
    if (delta === 0) {
      return { tone: 'muted', text: `Your attendance rate is unchanged compared with ${label}.` };
    }
    return {
      tone: delta > 0 ? 'green' : 'amber',
      icon: delta > 0 ? 'trend' : 'activity',
      text: `Your attendance rate is ${Math.abs(delta)} point${Math.abs(delta) === 1 ? '' : 's'} ${delta > 0 ? 'higher' : 'lower'} than ${label}.`
    };
  }, [total, rate, previous]);

  const recommendations = useMemo(() => {
    const out = [];
    if (total === 0) {
      out.push({
        tone: 'info',
        icon: 'calendar',
        text: 'No attendance has been recorded for this period yet. Your calendar will fill in as your school records sessions.'
      });
      out.push({
        tone: 'muted',
        icon: 'helpCircle',
        text: 'Unrecorded days are not treated as absences, so your rate stays blank until there is something real to calculate.'
      });
      return out;
    }

    if (counts.absent > 0) {
      out.push({
        tone: 'red',
        icon: 'alertCircle',
        text: `You have ${counts.absent} recorded absence${counts.absent === 1 ? '' : 's'} in this period. Review the dates in your history; if a record looks wrong, speak with your homeroom teacher.`
      });
    }
    if (counts.late > 0) {
      out.push({
        tone: 'amber',
        icon: 'clock',
        text: `You were marked late ${counts.late} time${counts.late === 1 ? '' : 's'} in this period. Arriving before the register keeps your record accurate.`
      });
    }
    if (counts.absent === 0 && counts.late === 0) {
      out.push({
        tone: 'green',
        icon: 'checkCircle',
        text: 'Every recorded session in this period is present, excused or approved leave. Your attendance record is consistent.'
      });
    }
    if (total < 5) {
      out.push({
        tone: 'muted',
        icon: 'activity',
        text: 'There is only a small amount of recorded history in this period, so patterns should be read with care.'
      });
    }
    return out.slice(0, 4);
  }, [counts, total]);

  return (
    <section className="att-panel att-insights" aria-labelledby="att-insights-title">
      <header className="att-panel-head">
        <div>
          <div className="att-panel-kicker"><Icon name="sparkles" size={15} /> From your records</div>
          <h2 id="att-insights-title" className="att-panel-title">Your attendance insights</h2>
          <p className="att-panel-sub">
            Understand your patterns and see where your record may need a second look.
          </p>
        </div>
      </header>

      <div className="att-insight-stack">
        <section className="att-insight-block" aria-labelledby="att-mix-title">
          <div className="att-insight-head">
            <h3 id="att-mix-title">Attendance mix</h3>
            <span className="att-insight-note">{formatRange(range.from, range.to)}</span>
          </div>
          {total === 0 ? (
            <p className="att-insight-empty">Nothing recorded in this period yet.</p>
          ) : (
            <>
              <div className="att-mix-bar" role="img" aria-label={mix.map(m => `${m.meta.label} ${m.count}`).join(', ')}>
                {mix.map((row) => (
                  <span
                    key={row.status}
                    className={`att-mix-seg att-tone-${row.meta.tone}`}
                    style={{ width: `${(row.count / total) * 100}%` }}
                    title={`${row.meta.label}: ${row.count}`}
                  />
                ))}
              </div>
              <ul className="att-mix-legend">
                {mix.map((row) => (
                  <li key={row.status}>
                    <span className={`att-mix-dot att-tone-${row.meta.tone}`} />
                    <span className="att-mix-label">{row.meta.label}</span>
                    <strong>{row.count}</strong>
                    <span className="att-mix-pct">{pct(row.count, total)}%</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </section>

        <section className="att-insight-block" aria-labelledby="att-consistency-title">
          <div className="att-insight-head">
            <h3 id="att-consistency-title">Consistency</h3>
            <span className="att-insight-note">{total} recorded session{total === 1 ? '' : 's'}</span>
          </div>
          <div className="att-consistency">
            <div className="att-consistency-value">
              <strong>{rate != null ? `${rate}%` : '—'}</strong>
              <span>attendance rate</span>
            </div>
            <div className="att-consistency-detail">
              <div className="att-consistency-line">
                <span>Attended</span>
                <strong>{counts.attended ?? 0} of {total}</strong>
              </div>
              <div className="att-consistency-line">
                <span>Absent</span>
                <strong>{counts.absent ?? 0}</strong>
              </div>
              <div className={`att-comparison att-tone-${comparison.tone}`}>
                {comparison.icon && <Icon name={comparison.icon} size={14} />}
                <span>{comparison.text}</span>
              </div>
            </div>
          </div>
        </section>

        <section className="att-insight-block" aria-labelledby="att-trend-title">
          <div className="att-insight-head">
            <h3 id="att-trend-title">Attendance trend</h3>
            <span className="att-insight-note">Recorded sessions only</span>
          </div>
          <TrendChart trend={trend} />
        </section>

        <section className="att-insight-block" aria-labelledby="att-notes-title">
          <div className="att-insight-head">
            <h3 id="att-notes-title">What stands out</h3>
            <span className="att-insight-note">Based on this period</span>
          </div>
          <ul className="att-notes">
            {recommendations.map((note, i) => (
              <li key={i} className={`att-note att-tone-${note.tone}`}>
                <span className="att-note-icon"><Icon name={note.icon} size={15} /></span>
                <span>{note.text}</span>
              </li>
            ))}
          </ul>
          <Link to="/student/leave" className="att-leave-link">
            <Icon name="send" size={14} />
            Request leave or report an absence
            <Icon name="chevronRight" size={13} />
          </Link>
          {meta?.term?.name && (
            <p className="att-insight-footnote">
              Showing records within the configured {meta.semester ? 'semester' : 'term'} context.
            </p>
          )}
        </section>
      </div>
    </section>
  );
}
