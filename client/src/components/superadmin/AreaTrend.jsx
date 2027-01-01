import { useEffect, useRef, useState } from 'react';

// A small area/line chart for the Owner Console, in the same hand-rolled-SVG
// spirit as ../charts.jsx (no charting dependency, colours from theme tokens).
// It exists separately because the shared charts hardcode exam-specific labels
// and semantics; this one charts platform registrations over time.
//
// The width is measured so the line is drawn 1:1 with its column instead of
// being stretched by viewBox scaling, which would distort the stroke and dots.

const GRID = 'var(--divider)';

export default function AreaTrend({
  points = [],
  height = 200,
  ariaLabel = 'Trend over time',
  unit = 'new'
}) {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.max(260, Math.round(el.getBoundingClientRect().width)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const data = (points || []).filter((p) => p && p.total != null);

  if (data.length === 0) {
    return (
      <div className="at-wrap" ref={wrapRef}>
        <div className="at-empty">No registrations to chart yet.</div>
      </div>
    );
  }

  const W = width || 620;
  const H = height;
  const padL = 38;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const plotW = Math.max(20, W - padL - padR);
  const plotH = Math.max(20, H - padT - padB);

  const peak = Math.max(0, ...data.map((p) => p.total));
  // A whole axis for a single registration looks broken; keep a floor of 4 so
  // the line sits near the bottom until real volume arrives.
  const yMax = Math.max(4, peak);

  const n = data.length;
  const xOf = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const yOf = (v) => padT + plotH - (Math.min(yMax, Math.max(0, v)) / yMax) * plotH;

  const coords = data.map((p, i) => [xOf(i), yOf(p.total)]);
  const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
  const area = n > 1
    ? `${line} L${coords[n - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`
    : '';

  const ticks = [0, Math.round(yMax / 2), yMax].filter((t, i, a) => a.indexOf(t) === i);

  // A written summary so the chart is usable without sight of it.
  const summary = data.map((p) => `${p.label}: ${p.total}`).join(', ');

  const gradId = 'owner-area-fill';

  return (
    <div className="at-wrap" ref={wrapRef}>
      <svg width={W} height={H} className="at-svg" role="img" aria-label={`${ariaLabel}. ${summary}`}>
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.3" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {ticks.map((t) => {
          const y = yOf(t);
          return (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke={GRID} strokeWidth="1" />
              <text x={padL - 8} y={y} textAnchor="end" dominantBaseline="central" className="at-axis">{t}</text>
            </g>
          );
        })}

        {area && <path d={area} fill={`url(#${gradId})`} stroke="none" />}
        {n > 1 && (
          <path d={line} fill="none" stroke="var(--primary)" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
        )}

        {data.map((p, i) => {
          const [cx, cy] = coords[i];
          return (
            <g key={p.label || i}>
              <circle cx={cx} cy={cy} r="4.4" fill="var(--primary)" stroke="var(--card-bg)" strokeWidth="2">
                <title>{`${p.total} ${unit} in ${p.label}`}</title>
              </circle>
              <text x={cx} y={padT + plotH + 18} textAnchor="middle" className="at-axis">{p.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
