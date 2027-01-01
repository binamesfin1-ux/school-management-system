import { useEffect, useState } from 'react';
import Icon from './Icon';

// Renders one category card with an icon header. Both enrollment forms are just
// a stack of these, so a section looks the same on the public wizard and the
// registrar's desk.
export function EnrollSection({ id, icon, title, subtitle, tag, children }) {
  return (
    <section id={id} className="enroll-section">
      <div className="enroll-section-head">
        <span className="enroll-section-icon"><Icon name={icon} size={20} /></span>
        <div style={{ minWidth: 0 }}>
          <div className="enroll-section-title">{title}</div>
          {subtitle && <div className="enroll-section-sub">{subtitle}</div>}
        </div>
        {tag}
      </div>
      {children}
    </section>
  );
}

function mb(bytes) { return Math.round(bytes / (1024 * 1024) * 10) / 10; }

// File picker styled as a dashed drop target. Renders its own .form-field so it
// drops straight into a .form-grid; `wide` spans the full row.
export function EnrollFile({ label, name, accept, maxMb, file, onPick, hint, wide }) {
  const tooBig = file && file.size > maxMb * 1024 * 1024;
  return (
    <div className={wide ? 'form-field wide' : 'form-field'}>
      <label>{label}</label>
      <div className="enroll-file">
        <input type="file" accept={accept} onChange={(e) => onPick(name, e.target.files[0] || null)} />
      </div>
      {tooBig
        ? <span className="enroll-file-meta bad">{mb(file.size)} MB — too large, keep it under {maxMb} MB.</span>
        : file
          ? <span className="enroll-file-meta ok">{file.name} · {mb(file.size)} MB</span>
          : hint
            ? <span className="enroll-file-meta text-muted">{hint}</span>
            : null}
    </div>
  );
}

// Sticky side rail. `items` is [{ id, label, done }]; clicking scrolls the form
// to that card rather than navigating, so the whole thing stays one page.
export function EnrollNav({ items }) {
  const [active, setActive] = useState(items[0]?.id);
  // Keyed by the id list, not the array identity: `items` is rebuilt on every
  // parent render (each keystroke), and re-observing each time would churn the
  // observer for no reason. The ids only change when the sections themselves do.
  const key = items.map((it) => it.id).join('|');

  useEffect(() => {
    const nodes = key.split('|').map((id) => document.getElementById(id)).filter(Boolean);
    if (!nodes.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActive(visible[0].target.id);
      },
      { rootMargin: '-15% 0px -70% 0px', threshold: [0, 1] }
    );
    nodes.forEach((n) => io.observe(n));
    return () => io.disconnect();
  }, [key]);

  const jump = (id) => {
    const el = document.getElementById(id);
    if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <div className="enroll-rail">
      <nav className="enroll-nav" aria-label="Form sections">
        {items.map((it, i) => (
          <button
            key={it.id}
            type="button"
            className={`enroll-nav-item${active === it.id ? ' active' : ''}${it.done ? ' done' : ''}`}
            onClick={() => jump(it.id)}
          >
            <span className="enroll-nav-num">{i + 1}</span>
            <span>{it.label}</span>
            {it.done && <span className="enroll-nav-check"><Icon name="checkCircle" size={14} /></span>}
          </button>
        ))}
      </nav>
    </div>
  );
}

// Shared progress meter markup used in both heroes.
export function EnrollProgress({ done, total, pct, label = 'Completed' }) {
  return (
    <div className="enroll-progress">
      <div className="enroll-progress-top">
        <span className="enroll-progress-label">{label}</span>
        <span className="enroll-progress-value">{done} of {total} · {pct}%</span>
      </div>
      <div className="enroll-progress-track" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
        <div className="enroll-progress-bar" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}
