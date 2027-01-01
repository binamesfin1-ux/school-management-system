import { useCallback, useEffect, useRef, useState } from 'react';
import Icon from '../Icon';

// Shared furniture for the platform-owner pages. Kept together so every owner
// screen renders alerts, modals and status pills the same way instead of each
// page growing its own slightly-different copy.

export function fmt(n) {
  return n == null ? '—' : Number(n).toLocaleString();
}

export function fmtDate(d) {
  return d ? new Date(d).toLocaleDateString() : '—';
}

export function fmtDateTime(d) {
  return d ? new Date(d).toLocaleString() : '—';
}

export function PageHead({ title, subtitle, children }) {
  return (
    <div className="sa-head">
      <div>
        <h1>{title}</h1>
        {subtitle && <p>{subtitle}</p>}
      </div>
      {children && <div className="flex gap-2" style={{ flexWrap: 'wrap' }}>{children}</div>}
    </div>
  );
}

const TONE_ICON = { success: 'checkCircle', error: 'alert', info: 'checkCircle' };

export function Alert({ tone = 'info', children, onRetry }) {
  const errorish = tone === 'error';
  return (
    <div className={`sa-alert ${errorish ? 'error' : 'info'}`} role={errorish ? 'alert' : 'status'}>
      <Icon name={TONE_ICON[tone] || 'alert'} size={16} />
      <div>
        <div>{children}</div>
        {onRetry && <button className="btn btn-outline btn-sm" style={{ marginTop: 8 }} onClick={onRetry}>Try again</button>}
      </div>
    </div>
  );
}

// A flash notice that clears itself. Returns { notice, flash, node } so a page
// can call flash('success', 'Saved.') and drop {node} into its tree.
export function useFlash(timeout = 4000) {
  const [notice, setNotice] = useState(null);
  const flash = useCallback((tone, text) => {
    setNotice({ tone, text });
    setTimeout(() => setNotice(null), timeout);
  }, [timeout]);
  const node = notice ? <Alert tone={notice.tone}>{notice.text}</Alert> : null;
  return { notice, flash, node };
}

export function Modal({ title, onClose, children, width }) {
  return (
    <div className="sa-modal-backdrop" onClick={onClose}>
      <div className="sa-modal" style={width ? { maxWidth: width } : undefined} onClick={(e) => e.stopPropagation()}>
        <div className="panel-title">{title}</div>
        {children}
      </div>
    </div>
  );
}

// Maps a state name to a pill. One table, so a status can never render green on
// one page and red on another.
const STATUS_TONE = {
  operational: 'tag-green', active: 'tag-green', published: 'tag-green', resolved: 'tag-green', assigned: 'tag-green',
  degraded: 'tag-amber', unmanaged: 'tag-amber', open: 'tag-amber', minor: 'tag-amber', trial: 'tag-blue', investigating: 'tag-blue',
  unavailable: 'tag-red', suspended: 'tag-red', major: 'tag-red', critical: 'tag-red', archived: 'tag-gray',
  not_configured: 'tag-gray', unknown: 'tag-dark', draft: 'tag-gray', info: 'tag-gray'
};

const STATUS_LABEL = {
  not_configured: 'Not configured',
  unmanaged: 'No director',
  unavailable: 'Unavailable'
};

export function StatusTag({ status }) {
  if (!status) return null;
  const tone = STATUS_TONE[status] || 'tag-gray';
  const label = STATUS_LABEL[status] || status.charAt(0).toUpperCase() + status.slice(1);
  return <span className={`tag ${tone}`}>{label}</span>;
}

// Fetch-on-mount helper with loading/error/retry, so pages don't all hand-roll
// the same three states.
export function useResource(fetcher, deps = []) {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  // The fetcher closes over the caller's current filters, so it changes every
  // render. Hold it in a ref instead of the dependency list: `deps` then only
  // carries what should actually trigger a reload.
  const fetcherRef = useRef(fetcher);
  useEffect(() => { fetcherRef.current = fetcher; });
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setData(await fetcherRef.current());
    } catch (err) {
      setError(err.response?.status === 401
        ? 'Your session has expired. Sign out and sign in again.'
        : err.response?.data?.error || 'Could not load this page. Check that the server is running.');
    } finally {
      setLoading(false);
    }
  }, []);
  const depsKey = JSON.stringify(deps);
  useEffect(() => { load(); }, [load, depsKey]);
  return { data, loading, error, reload: load, setData };
}

export function Loading({ label = 'Loading…' }) {
  return (
    <div style={{ display: 'grid', placeItems: 'center', minHeight: 180 }}>
      <div className="spinner" aria-label={label} />
    </div>
  );
}

export function Empty({ icon = 'inbox', children }) {
  return (
    <div className="sa-empty">
      <Icon name={icon} size={26} />
      <span>{children}</span>
    </div>
  );
}
