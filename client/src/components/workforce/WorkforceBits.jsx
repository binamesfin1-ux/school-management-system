import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../Icon';
import {
  employmentMeta,
  initialsFor,
  presenceMeta,
  roleLabel,
  roleTone
} from '../../utils/workforce';

// A small, shared vocabulary for the workforce screens. Keeping the avatar,
// role badge, employment badge and presence indicator in one place means the
// directory table, grid cards, quick view and profile page cannot drift into
// four subtly different definitions of "Active" or "Online".

function avatarHue(name) {
  let hue = 0;
  const text = String(name || '');
  for (let i = 0; i < text.length; i += 1) {
    hue = (hue * 31 + text.charCodeAt(i)) % 360;
  }
  return hue;
}

export function WorkerAvatar({ worker, size = '', className = '' }) {
  const name = worker?.fullName || worker?.full_name || worker?.username || '';
  const hue = avatarHue(name);
  const style = {
    '--avatar-a': `hsl(${hue} 56% 46%)`,
    '--avatar-b': `hsl(${(hue + 42) % 360} 62% 36%)`
  };
  const classes = `wf-avatar${size ? ` wf-avatar-${size}` : ''}${className ? ` ${className}` : ''}`;
  return (
    <span className={classes} style={style} aria-hidden="true">
      {worker?.profileImage
        ? <img src={worker.profileImage} alt="" loading="lazy" />
        : initialsFor(name)}
    </span>
  );
}

export function RoleBadge({ role }) {
  return (
    <span className={`wf-badge wf-role-${roleTone(role)}`}>{roleLabel(role)}</span>
  );
}

export function EmploymentBadge({ worker, showDot = true }) {
  const meta = employmentMeta(worker);
  return (
    <span
      className={`wf-badge wf-status-${meta.key === 'active' ? 'active' : 'inactive'}`}
      title={meta.detail}
    >
      {showDot && <span className="wf-badge-dot" aria-hidden="true" />}
      {meta.label}
    </span>
  );
}

export function PresenceIndicator({ worker, title }) {
  const meta = presenceMeta(worker);
  return (
    <span className="wf-presence" title={title || meta.detail}>
      <span className={`wf-presence-dot ${meta.key === 'online' ? 'online' : 'offline'}`} aria-hidden="true" />
      {meta.label}
    </span>
  );
}

export function WorkerIdentity({ worker, to, note }) {
  const name = worker?.fullName || worker?.full_name || worker?.username || 'Unnamed worker';
  const body = (
    <>
      <WorkerAvatar worker={worker} />
      <span className="wf-identity-main">
        <span className="wf-name" title={name}>{name}</span>
        <span className="wf-username">@{worker?.username || 'unknown'}</span>
        {note && <span className="wf-identity-note" title={note}>{note}</span>}
      </span>
    </>
  );
  return (
    <div className="wf-identity">
      {to
        ? <Link to={to} className="wf-identity-link">{body}</Link>
        : <span className="wf-identity-link">{body}</span>}
    </div>
  );
}

// A table header that sorts by one column. `aria-sort` lives on the <th> in the
// page; this button only exposes the action and the current direction.
export function SortHeader({ label, column, sortKey, sortDir, onSort }) {
  const active = sortKey === column;
  return (
    <button
      type="button"
      className={`wf-sort${active ? ' is-active' : ''}`}
      onClick={() => onSort(column)}
      title={active && sortDir === 'asc' ? 'Sort descending' : 'Sort ascending'}
    >
      {label}
      <Icon
        name="chevronDown"
        size={12}
        style={{ transform: active && sortDir === 'desc' ? 'rotate(180deg)' : undefined }}
      />
    </button>
  );
}

// React needs the DOM property for the mixed checked/unchecked state of a
// "select this page" checkbox; the `indeterminate` attribute does not exist.
export function SelectCheckbox({ checked, indeterminate = false, onChange, label, disabled = false, title }) {
  const ref = useRef(null);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = Boolean(indeterminate);
  }, [indeterminate]);
  return (
    <input
      ref={ref}
      type="checkbox"
      className="wf-check"
      checked={Boolean(checked)}
      onChange={onChange}
      aria-label={label}
      disabled={disabled}
      title={title}
    />
  );
}
