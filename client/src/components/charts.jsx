// Chart primitives for the Analytics Report.
//
// Hand-rolled SVG rather than a charting library: the project spec calls for
// vanilla CSS and no new dependencies, and these four shapes (donut, grouped
// bar, diverging bar, scatter) cover every metric the report needs.
//
// All of them read their colors from CSS custom properties via currentColor and
// explicit `var()` strings, so both themes work without a second code path.
// Every chart takes a `height` and scales to its container width through
// viewBox + preserveAspectRatio, so no resize observer is needed.

import React, { useEffect, useRef, useState } from 'react';

const GRID_LINE = 'var(--divider)';

function pctOf(value, total) {
  if (!total) return 0;
  return Math.max(0, Math.min(100, (value / total) * 100));
}

// Rounds to 2dp so a long tail of decimals never renders as "62.50000000001".
function fmt(n, dp = 1) {
  if (n == null || Number.isNaN(n)) return '—';
  return Number(n.toFixed(dp)).toString();
}

/* ------------------------------------------------------------------ *
 * Donut — used for pass/fail and sex splits.
 * `slices`: [{ key, label, value, color }]
 * ------------------------------------------------------------------ */
export function Donut({ slices, size = 180, thickness = 22, centerLabel, centerValue, caption }) {
  const data = (slices || []).filter(s => s.value > 0);
  const total = data.reduce((a, s) => a + s.value, 0);
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;

  // A donut with nothing in it would draw an empty ring; show the muted ring
  // plus an explicit "no data" caption instead.
  if (!total) {
    return (
      <div className="viz-donut-wrap">
        <svg width={size} height={size} className="viz-donut" role="img" aria-label={caption || 'No data'}>
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={GRID_LINE} strokeWidth={thickness} />
          <text x="50%" y="50%" textAnchor="middle" dominantBaseline="central" className="viz-donut-empty">No data</text>
        </svg>
      </div>
    );
  }

  // Cumulative offset accumulates inside the reduce rather than a mutable
  // variable so each arc's position is derived, not tracked across renders.
  const offsetOf = data.reduce((acc, s, i) => {
    const running = data.slice(0, i).reduce((a, prev) => a + (prev.value / total) * c, 0);
    acc[i] = running;
    return acc;
  }, []);

  const arcs = data.map((s, i) => {
    const frac = s.value / total;
    const dash = frac * c;
    return (
      <circle
        key={s.key}
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        stroke={s.color}
        strokeWidth={thickness}
        strokeDasharray={`${dash} ${c - dash}`}
        strokeDashoffset={-offsetOf[i]}
        transform={`rotate(-90 ${size / 2} ${size / 2})`}
        strokeLinecap="butt"
      >
        <title>{`${s.label}: ${s.value} (${fmt(frac * 100)}%)`}</title>
      </circle>
    );
  });

  return (
    <div className="viz-donut-wrap">
      <svg width={size} height={size} className="viz-donut" role="img" aria-label={caption || 'Distribution'}>
        {arcs}
        {centerValue != null && (
          <>
            <text x="50%" y="46%" textAnchor="middle" dominantBaseline="central" className="viz-donut-value">{centerValue}</text>
            {centerLabel && (
              <text x="50%" y="64%" textAnchor="middle" dominantBaseline="central" className="viz-donut-label">{centerLabel}</text>
            )}
          </>
        )}
      </svg>
      <ul className="viz-legend">
        {data.map(s => (
          <li key={s.key}>
            <span className="viz-swatch" style={{ background: s.color }} />
            <span className="viz-legend-label">{s.label}</span>
            <strong className="viz-legend-value">{s.value}</strong>
            <span className="viz-legend-pct">{fmt(pctOf(s.value, total))}%</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Grouped vertical bars — one group per category, `series` per bar.
 * `categories`: [{ key, label, values: [n|null], meta }]
 * `series`:    [{ key, label, color }]
 * ------------------------------------------------------------------ */
export function GroupedBars({ categories, series, height = 220, valueSuffix = '', max, onSelect }) {
  const cats = categories || [];
  if (!cats.length) return <div className="empty">No data to chart yet.</div>;

  const allValues = cats.flatMap(c => (c.values || []).filter(v => v != null));
  const top = max != null ? max : Math.max(100, ...allValues);
  const n = series.length;

  const ticks = [0, 25, 50, 75, 100].filter(t => t <= top);
  const W = 100; // viewBox width in arbitrary units; y is also 0..100
  const H = 100;
  const padLeft = 6;
  const padBottom = 14;
  const plotW = W - padLeft;
  const plotH = H - padBottom;
  const groupW = plotW / cats.length;
  // Leave a gap between groups and a gap between bars inside one group.
  const innerW = groupW * 0.72;
  const barW = n > 0 ? innerW / n : innerW;

  return (
    <div className="viz-chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="viz-bars" style={{ height }} role="img">
        {ticks.map(t => {
          const y = plotH - (t / top) * plotH;
          return (
            <g key={t}>
              <line x1={padLeft} x2={W} y1={y} y2={y} stroke={GRID_LINE} strokeWidth="0.4" />
              <text x={0} y={y} className="viz-axis" dominantBaseline="central">{t}</text>
            </g>
          );
        })}
        {cats.map((c, i) => {
          const gx = padLeft + i * groupW + groupW / 2;
          return (
            <g key={c.key} onClick={onSelect ? () => onSelect(c) : undefined} className={onSelect ? 'viz-group viz-clickable' : 'viz-group'}>
              {(c.values || []).map((v, si) => {
                if (v == null) return null;
                const h = Math.max(0.6, (v / top) * plotH);
                const x = gx - innerW / 2 + si * barW;
                const y = plotH - h;
                return (
                  <g key={series[si] ? series[si].key : si}>
                    <rect
                      x={x} y={y} width={Math.max(0.8, barW * 0.86)} height={h}
                      fill={series[si] ? series[si].color : 'var(--primary)'}
                      rx="0.8"
                    >
                      <title>{`${c.label} · ${series[si] ? series[si].label : ''}: ${fmt(v)}${valueSuffix}`}</title>
                    </rect>
                    <text x={x + barW * 0.43} y={y - 1.6} textAnchor="middle" className="viz-bar-value">{fmt(v, 0)}</text>
                  </g>
                );
              })}
              <text x={gx} y={plotH + 5} textAnchor="middle" className="viz-axis">{c.label}</text>
              {c.sublabel && <text x={gx} y={plotH + 9.5} textAnchor="middle" className="viz-axis-sub">{c.sublabel}</text>}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Horizontal bars — subject averages, teacher results, bands.
 * `rows`: [{ key, label, value, max, color, sublabel, tag }]
 * ------------------------------------------------------------------ */
export function HorizontalBars({ rows, max, valueSuffix = '', height, onSelect }) {
  const data = (rows || []).filter(r => r.value != null);
  if (!data.length) return <div className="empty">No data to chart yet.</div>;
  const top = max != null ? max : Math.max(1, ...data.map(r => r.value));

  return (
    <div className="viz-hbars">
      {data.map(r => (
        <div
          key={r.key}
          className={`viz-hbar-row${onSelect ? ' viz-clickable' : ''}`}
          onClick={onSelect ? () => onSelect(r) : undefined}
        >
          <div className="viz-hbar-head">
            <span className="viz-hbar-label" title={r.label}>{r.label}</span>
            {r.tag && <span className={`tag ${r.tagClass || 'tag-blue'}`}>{r.tag}</span>}
            <strong className="viz-hbar-value">{fmt(r.value)}{valueSuffix}</strong>
          </div>
          <div className="viz-hbar-track" style={height ? { height } : undefined}>
            <span
              className="viz-hbar-fill"
              style={{ width: `${pctOf(r.value, top)}%`, background: r.color || 'var(--primary)' }}
            />
          </div>
          {r.sublabel && <div className="viz-hbar-sub">{r.sublabel}</div>}
        </div>
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Diverging bars — semester 1 vs 2 change. Zero sits in the middle so a
 * decline reads to the left and an improvement to the right.
 * `rows`: [{ key, label, value, sublabel }]
 * ------------------------------------------------------------------ */
export function DivergingBars({ rows, valueSuffix = ' pts' }) {
  const data = (rows || []).filter(r => r.value != null);
  if (!data.length) return <div className="empty">Not enough data for a trend yet — both semesters must have marks.</div>;
  const extent = Math.max(1, ...data.map(r => Math.abs(r.value)));
  const unit = String(valueSuffix || '').trim();
  const unitText = unit ? ` ${unit}` : '';

  // HTML bars rather than a stretched SVG: labels stay a real font size and
  // every grade gets its own readable line with the zero point in the middle.
  return (
    <div className="viz-diverge" role="group" aria-label="Movement between semesters">
      <div className="viz-diverge-legend" aria-hidden="true">
        <span className="is-down">← Declined</span>
        <span className="viz-diverge-note">Average score change{unitText ? ` (${unit})` : ''}</span>
        <span className="is-up">Improved →</span>
      </div>
      <div className="viz-diverge-rows">
        {data.map(r => {
          const tone = r.value > 0 ? 'is-up' : r.value < 0 ? 'is-down' : 'is-flat';
          const magnitude = Math.abs(r.value);
          const width = magnitude === 0 ? 0 : Math.max(1.5, (magnitude / extent) * 50);
          const delta = `${r.value > 0 ? '+' : ''}${fmt(r.value)}${unitText}`;
          const range = r.from != null && r.to != null ? `${fmt(r.from)} → ${fmt(r.to)}` : '';
          const direction = r.value > 0 ? 'up' : r.value < 0 ? 'down' : 'unchanged';
          const aria = `${r.label}: ${range ? `${range} average, ` : ''}${direction} ${fmt(magnitude)}${unitText}`;
          return (
            <div className="viz-diverge-row" key={r.key}>
              <span className="viz-diverge-label">{r.label}</span>
              <div className="viz-diverge-track" role="img" aria-label={aria}>
                <span className="viz-diverge-half is-down" aria-hidden="true" />
                <span className="viz-diverge-half is-up" aria-hidden="true" />
                <span className="viz-diverge-axis" aria-hidden="true" />
                {magnitude > 0 && (
                  <span
                    className={`viz-diverge-bar ${tone}`}
                    style={{
                      width: `${width}%`,
                      ...(r.value > 0 ? { left: '50%' } : { right: '50%' })
                    }}
                    aria-hidden="true"
                  />
                )}
              </div>
              <span className={`viz-diverge-value ${tone}`}>
                <strong>{delta}</strong>
                {range && <small>{range}</small>}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Scatter — attendance (x) against average (y), one dot per student.
 * Built from banded aggregates rather than raw students: the caller passes
 * already-banded points, so no identifying information reaches the client.
 * `points`: [{ x, y, count, label }]
 * ------------------------------------------------------------------ */
export function Scatter({ points, height = 240, xLabel, yLabel, xMax = 100, yMax = 100 }) {
  const data = (points || []).filter(p => p.x != null && p.y != null);
  if (data.length < 2) return <div className="empty">Need at least two students with both attendance and marks recorded.</div>;

  const W = 100;
  const H = 100;
  const padL = 7;
  const padB = 12;
  const padT = 4;
  const plotW = W - padL;
  const plotH = H - padB - padT;

  // Largest bubble first so small dots stay visible on top of large ones.
  const maxCount = Math.max(...data.map(p => p.count || 1));
  const radius = (c) => 1.1 + ((c || 1) / maxCount) * 2.6;

  return (
    <div className="viz-chart-scroll">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="viz-scatter" style={{ height }} role="img">
        {[0, 25, 50, 75, 100].map(t => {
          const y = padT + plotH - (t / yMax) * plotH;
          const x = padL + (t / xMax) * plotW;
          return (
            <g key={t}>
              <line x1={padL} x2={W} y1={y} y2={y} stroke={GRID_LINE} strokeWidth="0.4" />
              <line x1={x} x2={x} y1={padT} y2={padT + plotH} stroke={GRID_LINE} strokeWidth="0.4" />
              <text x={1} y={y} className="viz-axis" dominantBaseline="central">{t}</text>
              <text x={x} y={H - 3} textAnchor="middle" className="viz-axis">{t}</text>
            </g>
          );
        })}
        {data.map(p => {
          const cx = padL + (p.x / xMax) * plotW;
          const cy = padT + plotH - (p.y / yMax) * plotH;
          return (
            <circle key={p.key || `${p.x}-${p.y}`} cx={cx} cy={cy} r={radius(p.count)} fill="var(--primary)" opacity="0.62">
              <title>{`${p.label || ''}\nattendance ${fmt(p.x, 0)}% · average ${fmt(p.y)}\n${p.count} student(s)`}</title>
            </circle>
          );
        })}
        {xLabel && <text x={padL + plotW / 2} y={H - 0.5} textAnchor="middle" className="viz-axis-title">{xLabel}</text>}
        {yLabel && <text x={1} y={padT + plotH / 2} textAnchor="middle" className="viz-axis-title" transform={`rotate(-90 1 ${padT + plotH / 2})`}>{yLabel}</text>}
      </svg>
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Stacked proportion bar — a single horizontal 100% bar split by sex or
 * by outcome. Used inside grade cards where a full donut would not fit.
 * `slices`: [{ key, label, value, color }]
 * ------------------------------------------------------------------ */
export function StackedBar({ slices, height = 12 }) {
  const data = (slices || []).filter(s => s.value > 0);
  const total = data.reduce((a, s) => a + s.value, 0);
  if (!total) return <div className="viz-stack-empty">No data</div>;
  return (
    <div className="viz-stack" style={{ height }}>
      {data.map(s => (
        <span
          key={s.key}
          style={{ width: `${pctOf(s.value, total)}%`, background: s.color }}
          title={`${s.label}: ${s.value} (${fmt(pctOf(s.value, total))}%)`}
        />
      ))}
    </div>
  );
}

/* ------------------------------------------------------------------ *
 * Sparkline — a bare line for a two-point series (sem 1 → sem 2).
 * `points`: [n, n]
 * ------------------------------------------------------------------ */
export function Sparkline({ points, width = 90, height = 26, color }) {
  const data = (points || []).filter(v => v != null);
  if (data.length < 2) return null;
  const min = Math.min(...data);
  const max = Math.max(...data);
  const span = max - min || 1;
  const step = width / (data.length - 1);
  const coords = data.map((v, i) => [i * step, height - 2 - ((v - min) / span) * (height - 4)]);
  const d = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
  const stroke = color || (data[data.length - 1] >= data[0] ? 'var(--accent)' : 'var(--danger)');
  return (
    <svg width={width} height={height} className="viz-spark" aria-hidden="true">
      <path d={d} fill="none" stroke={stroke} strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <circle cx={coords[coords.length - 1][0]} cy={coords[coords.length - 1][1]} r="2" fill={stroke} />
    </svg>
  );
}

/* ------------------------------------------------------------------ *
 * ProgressLine — the student dashboard's exam-progress chart.
 * `series`:  [{ key, label, value }]  (value expected as a 0..100-ish score,
 *            or a raw score with `max` supplied so it can be normalised).
 * `max`:     optional ceiling used to scale the y axis when values are raw.
 * `reference`: optional "pass mark" drawn as a dashed line (same units as values).
 * `height`:  rendered height while the viewBox stretches to the column width.
 * ------------------------------------------------------------------ */
/* ------------------------------------------------------------------ *
 * ProgressLine — the student dashboard's exam-progress chart.
 *
 * A real line graph, drawn at the container's measured pixel width so the
 * stroke, dots and labels are never stretched by a viewBox. It plots one point
 * per released exam result in the order the exams were sat, which is the same
 * series the Exam History page reads — the chart and the list can never tell
 * different stories.
 *
 * `series`:  [{ key, label, value }]  (value is a 0..100 score, or a raw score
 *            with `max` supplied so the y axis scales to it).
 * `max`:     optional ceiling used to scale the y axis when values are raw.
 * `reference`: optional "pass mark" drawn as a dashed line (same units).
 * `height`:  rendered height, in pixels.
 * ------------------------------------------------------------------ */
export function ProgressLine({ series = [], reference = null, max = null, height = 240, suffix = '%' }) {
  const data = (series || []).filter(p => p.value != null);
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(0);

  // Track the container width so the graph is drawn 1:1 with its column rather
  // than scaled to fit, which is what keeps the line from looking distorted.
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const measure = () => setWidth(Math.max(280, Math.round(el.getBoundingClientRect().width)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  if (data.length === 0) {
    return (
      <div className="viz-line-wrap" ref={wrapRef}>
        <div className="viz-line-empty">
          No released exam results yet — your progress line starts with your first result.
        </div>
      </div>
    );
  }

  const W = width || 640;
  const H = height;
  const padL = 42;
  const padR = 22;
  const padT = 30;
  const padB = data.length > 4 ? 56 : 36;
  const plotW = Math.max(20, W - padL - padR);
  const plotH = Math.max(20, H - padT - padB);

  const top = max != null
    ? Math.max(max, ...data.map(p => p.value))
    : Math.max(100, ...data.map(p => p.value));
  const yMax = top > 0 ? top : 100;

  const n = data.length;
  // A single result still draws a point: centre it rather than dividing by zero.
  const xOf = (i) => (n === 1 ? padL + plotW / 2 : padL + (i / (n - 1)) * plotW);
  const yOf = (v) => padT + plotH - (Math.max(0, Math.min(yMax, v)) / yMax) * plotH;

  const coords = data.map((p, i) => [xOf(i), yOf(p.value)]);
  // Straight segments between consecutive results — a genuine line graph, so the
  // slope between two exams is read directly rather than through a fitted curve.
  const line = coords.map((c, i) => `${i === 0 ? 'M' : 'L'}${c[0].toFixed(1)},${c[1].toFixed(1)}`).join(' ');
  const area = n > 1
    ? `${line} L${coords[n - 1][0].toFixed(1)},${(padT + plotH).toFixed(1)} L${coords[0][0].toFixed(1)},${(padT + plotH).toFixed(1)} Z`
    : '';

  // Y ticks: the familiar 0/25/50/75/100 for a percentage axis, otherwise four
  // evenly spaced marks up to the supplied ceiling.
  const ticks = yMax === 100
    ? [0, 25, 50, 75, 100]
    : [0, 0.25, 0.5, 0.75, 1].map(f => Math.round(yMax * f));

  // Show every exam label when they fit, otherwise sample them so names never
  // overlap each other on the axis.
  const maxLabels = Math.max(2, Math.floor(plotW / 72));
  let labelIdx;
  if (n <= maxLabels) {
    labelIdx = data.map((_, i) => i);
  } else {
    const step = (n - 1) / (maxLabels - 1);
    labelIdx = [...new Set(Array.from({ length: maxLabels }, (_, k) => Math.round(k * step)))];
  }
  const rotateLabels = n > 5;

  const passY = reference != null ? yOf(reference) : null;
  const gradId = 'viz-line-fill';

  return (
    <div className="viz-line-wrap" ref={wrapRef}>
      <svg width={W} height={H} className="viz-line" role="img" aria-label="Exam score progress over time">
        <defs>
          <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.28" />
            <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
          </linearGradient>
        </defs>

        {ticks.map(t => {
          const y = yOf(t);
          return (
            <g key={t}>
              <line x1={padL} x2={W - padR} y1={y} y2={y} stroke={GRID_LINE} strokeWidth="1" />
              <text x={padL - 8} y={y} textAnchor="end" dominantBaseline="central" className="viz-line-axis">{t}{suffix === '%' ? '%' : ''}</text>
            </g>
          );
        })}

        {passY != null && (
          <g>
            <line x1={padL} x2={W - padR} y1={passY} y2={passY} stroke="var(--accent)" strokeWidth="1.4" strokeDasharray="6 5" />
            <text x={padL + 4} y={Math.max(10, passY - 5)} className="viz-line-axis" style={{ fill: 'var(--accent)', fontWeight: 700 }}>
              pass {fmt(reference, 0)}{suffix}
            </text>
          </g>
        )}

        {area && <path d={area} fill={`url(#${gradId})`} stroke="none" />}
        {n > 1 && <path d={line} fill="none" stroke="var(--primary)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round" />}

        {data.map((p, i) => {
          const pass = reference != null ? p.value >= reference : true;
          const [cx, cy] = coords[i];
          const showLabel = labelIdx.includes(i);
          const shown = rotateLabels ? String(p.label || '').slice(0, 14) : p.label;
          const vLabelY = cy - 12 < padT ? cy + 16 : cy - 12;
          return (
            <g key={p.key || i}>
              <circle cx={cx} cy={cy} r="4.8" fill={pass ? 'var(--accent)' : 'var(--danger)'} stroke="var(--card-bg)" strokeWidth="2">
                <title>{`${p.title || p.label || ''}${p.subjectName ? ` (${p.subjectName})` : ''}: ${fmt(p.value)}${suffix}`}</title>
              </circle>
              <text x={cx} y={vLabelY} textAnchor="middle" className="viz-line-point-value">{fmt(p.value, 0)}{suffix}</text>
              {showLabel && (
                <text
                  x={cx}
                  y={H - (rotateLabels ? 8 : 12)}
                  textAnchor={rotateLabels && i > 0 ? 'end' : 'middle'}
                  transform={rotateLabels ? `rotate(-28 ${cx} ${H - 8})` : undefined}
                  className="viz-line-axis"
                >
                  {shown}
                </text>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}

