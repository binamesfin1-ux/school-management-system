import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import Icon from '../Icon';
import { usePlatformStatus, OVERALL_LABEL } from './platformStatus';
import './ownerTopbar.css';

const SEVERITY_TONE = {
  critical: 'tag-red',
  warning: 'tag-amber',
  info: 'tag-gray'
};

const SEVERITY_LABEL = {
  critical: 'Critical',
  warning: 'Warning',
  info: 'Info'
};

// Component rows get their own words: "Checking…" suits the pill but would be
// wrong for a component the server cannot probe at all.
const COMPONENT_LABEL = {
  operational: 'Operational',
  degraded: 'Degraded',
  unavailable: 'Unavailable',
  not_configured: 'Not configured',
  unknown: 'Unknown'
};

/**
 * The owner's top-bar instrument panel: live platform health, the alert count
 * and a quick school search — all fed by the same store the dashboard uses.
 *
 * Rendered through AppShell's `badge` slot, so it appears on every owner page
 * and can never drift from what the console shows.
 */
export default function OwnerTopbar() {
  const navigate = useNavigate();
  const { data, error, reload } = usePlatformStatus();
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState('');
  const popRef = useRef(null);

  const health = data?.health;
  const alerts = data?.alerts || [];
  const overall = health?.overall || 'unknown';
  // With no reading yet the pill says so; after a failed fetch it must not
  // pretend to still be checking.
  const overallLabel = health ? OVERALL_LABEL[overall] : (error ? 'Status unknown' : 'Checking…');

  // The popover closes on Escape and on a click outside — the same contract as
  // the shell's own menus, so it can never be left stranded over the page.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === 'Escape') setOpen(false); };
    const onClick = (e) => {
      if (popRef.current && !popRef.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  const toggle = () => {
    const next = !open;
    setOpen(next);
    // Opening the panel is a request for a current reading; re-probe so the
    // owner never reads a stale verdict.
    if (next) reload();
  };

  const submitSearch = (e) => {
    e.preventDefault();
    const q = term.trim();
    if (!q) return;
    setOpen(false);
    navigate(`/superadmin/schools?q=${encodeURIComponent(q)}`);
  };

  return (
    <div className="ot-bar" ref={popRef}>
      <button
        type="button"
        className="ot-pill"
        onClick={toggle}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-label={`Platform status: ${overallLabel}. ${alerts.length} active alert${alerts.length === 1 ? '' : 's'}.`}
      >
        <span className={`ot-dot is-${overall}`} aria-hidden="true" />
        <span className="ot-pill-text">{overallLabel}</span>
        {alerts.length > 0 && (
          <span className="ot-count" aria-hidden="true">
            <Icon name="bell" size={12} />
            {alerts.length}
          </span>
        )}
      </button>

      <form className="ot-search" role="search" onSubmit={submitSearch}>
        <Icon name="search" size={15} />
        <input
          value={term}
          onChange={(e) => setTerm(e.target.value)}
          placeholder="Find a school…"
          aria-label="Search schools"
        />
      </form>

      {open && (
        <div className="ot-pop glass" role="dialog" aria-label="Platform status">
          <div className="ot-pop-head">
            <strong>Platform status</strong>
            <button type="button" className="ot-icon-btn" onClick={reload} aria-label="Re-check platform status">
              <Icon name="refresh" size={14} />
            </button>
          </div>

          {alerts.length > 0 && (
            <div className="ot-section">
              <span className="ot-section-label">Alerts</span>
              {alerts.map((a) => (
                <div className="ot-alert" key={a.key}>
                  <span className={`tag ${SEVERITY_TONE[a.severity] || 'tag-gray'}`}>
                    {SEVERITY_LABEL[a.severity] || a.severity}
                  </span>
                  <span className="ot-alert-text">
                    {a.message}
                    <button
                      type="button"
                      className="link-button"
                      onClick={() => { setOpen(false); navigate(a.to); }}
                    >
                      Open
                    </button>
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="ot-section">
            <span className="ot-section-label">Components</span>
            {(health?.components || []).map((c) => (
              <div className="ot-row" key={c.key}>
                <span className={`ot-dot is-${c.status}`} aria-hidden="true" />
                <span className="ot-row-label">{c.label}</span>
                <span className={`tag ${
                  c.status === 'operational' ? 'tag-green'
                    : c.status === 'degraded' ? 'tag-amber'
                      : c.status === 'unavailable' ? 'tag-red' : 'tag-gray'
                }`}>
                  {COMPONENT_LABEL[c.status] || c.status}
                </span>
              </div>
            ))}
            {!health && <div className="ot-muted">No reading yet.</div>}
          </div>

          <div className="ot-pop-foot">
            <span className="ot-muted">
              {health ? `Checked ${new Date(health.checkedAt).toLocaleTimeString()}` : 'Not checked yet'}
            </span>
            <button
              type="button"
              className="link-button"
              onClick={() => { setOpen(false); navigate('/superadmin/dashboard'); }}
            >
              Open console
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
