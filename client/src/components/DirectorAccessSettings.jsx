import { useCallback, useEffect, useState } from 'react';
import api from '../api';
import Icon from './Icon';
import { useRoleFlags } from '../utils/portal';
import { oversightEndpoint } from '../utils/oversight';
import { academicsLinks } from './academics/AcademicsLayout';
import { registrarLinks } from './registrar/RegistrarLayout';
import './portal.css';
import '../pages/pages.css';
import './director-access.css';

const WORKSPACE_COPY = {
  academics: {
    label: 'Academic Office',
    blurb: 'Choose which pages of the academic workspace the director can open.'
  },
  registrar: {
    label: 'Registrar',
    blurb: 'Choose which pages of the admissions workspace the director can open.'
  }
};

// Mirrors OVERSIGHT_PAGES on the server. Anything outside these keys is not
// persisted, so showing it would produce a switch that silently snaps back.
const OVERSIGHT_KEYS = {
  academics: new Set([
    'structure', 'subjects', 'coverage', 'timetable', 'exam-schedule', 'students', 'class-list',
    'teachers', 'marks-entry', 'exams', 'practice-quizzes', 'analytics', 'absence',
    'attendance', 'learning-resources', 'chat', 'family-portal', 'bnexus'
  ]),
  registrar: new Set([
    'admissions', 'students', 'transfers', 'payment-settings', 'chat', 'family-portal',
    'learning-resources', 'polls', 'absence', 'my-ratings', 'bnexus'
  ])
};

// The specialist's own "Director access" panel. It lives on their Profile now,
// not the workspace Overview: access is an account-level decision, so it sits
// with the person who owns the workspace. Whoever runs the workspace decides
// which of its pages the director may open; the director never sees this panel,
// and their navigation is trimmed in the workspace layouts from the same
// server-stored map. The maps are read-only for the director: the server
// refuses their PUTs outright.
export default function DirectorAccessSettings({ workspace }) {
  const { isDirector } = useRoleFlags();
  const links = workspace === 'academics' ? academicsLinks : registrarLinks;
  const copy = WORKSPACE_COPY[workspace] || WORKSPACE_COPY.academics;
  const [pages, setPages] = useState(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    if (isDirector) return;
    api.get(oversightEndpoint(workspace))
      .then((res) => {
        setPages(res.data?.pages || {});
        setDirty(false);
        setSaved(false);
      })
      .catch((e) => setError(e.response?.data?.error || 'Could not load director access.'))
      .finally(() => setLoading(false));
  }, [isDirector, workspace]);

  useEffect(() => { load(); }, [load]);

  const retry = () => {
    setError('');
    setLoading(true);
    load();
  };

  if (isDirector) return null;

  // Dashboard and profile are personal/always-open, so they are never part of
  // the share map; id-cards has no director permission at all.
  const allowed = OVERSIGHT_KEYS[workspace] || OVERSIGHT_KEYS.academics;
  const shareable = links.filter((l) => allowed.has(l.to));
  const enabledCount = pages ? shareable.filter((l) => pages[l.to]).length : 0;

  const markDirty = () => {
    setSaved(false);
    setDirty(true);
    setError('');
  };

  const toggle = (key) => {
    setPages((p) => ({ ...p, [key]: !p[key] }));
    markDirty();
  };

  const setAll = (value) => {
    setPages(Object.fromEntries(shareable.map((l) => [l.to, value])));
    markDirty();
  };

  const save = async () => {
    setSaving(true);
    setSaved(false);
    setError('');
    try {
      const res = await api.put(oversightEndpoint(workspace), { pages });
      if (res.data?.pages) setPages(res.data.pages);
      setSaved(true);
      setDirty(false);
    } catch (e) {
      setError(e.response?.data?.error || 'Could not save director access.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="da-shell" aria-label="Director access">
      <header className="da-head">
        <span className="da-mark" aria-hidden="true"><Icon name="shield" size={21} /></span>
        <div className="da-copy">
          <span className="da-kicker">{copy.label} · workspace governance</span>
          <h3 className="da-title">Director access</h3>
          <p className="da-sub">{copy.blurb} Pages you turn off are hidden from the director and blocked when opened directly.</p>
        </div>
        <div className="da-count" aria-live="polite">
          <strong>{enabledCount}<span>/{shareable.length}</span></strong>
          <em>pages shared</em>
        </div>
      </header>

      <div className="da-toolbar">
        <span className="da-toolbar-label"><Icon name="eye" size={14} /> Page visibility</span>
        <div className="da-quick">
          <button type="button" className="da-quick-btn" onClick={() => setAll(true)} disabled={!pages || saving || loading}>
            Allow all
          </button>
          <button type="button" className="da-quick-btn" onClick={() => setAll(false)} disabled={!pages || saving || loading}>
            Restrict all
          </button>
        </div>
      </div>

      {loading && !pages ? (
        <div className="da-skeleton" aria-label="Loading director access">
          {Array.from({ length: 6 }).map((_, i) => <span key={i} />)}
        </div>
      ) : error && !pages ? (
        <div className="da-error">
          <span>{error}</span>
          <button type="button" className="btn btn-outline btn-sm" onClick={retry}>Try again</button>
        </div>
      ) : (
        <div className="da-grid">
          {shareable.map((l) => {
            const on = !!pages?.[l.to];
            return (
              <button
                key={l.to}
                type="button"
                role="switch"
                aria-checked={on}
                className={`da-item${on ? ' is-on' : ''}`}
                disabled={!pages || saving}
                onClick={() => toggle(l.to)}
              >
                <span className="da-item-icon"><Icon name={l.icon} size={16} /></span>
                <span className="da-item-copy">
                  <strong>{l.label}</strong>
                  <em>{on ? 'Visible to director' : 'Hidden from director'}</em>
                </span>
                <span className="da-switch" aria-hidden="true"><span /></span>
              </button>
            );
          })}
        </div>
      )}

      <footer className="da-foot">
        <p className="da-note">
          <Icon name="info" size={14} />
          <span>
            Overview is always open.
            {workspace === 'registrar'
              ? ' ID Cards stays with the registrar because the director has no card permissions.'
              : ' Your own navigation never changes.'}
          </span>
        </p>
        <div className="da-actions">
          {error && pages && <span className="da-inline-error">{error}</span>}
          {saved && <span className="da-saved"><Icon name="checkCircle" size={14} /> Saved</span>}
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={save}
            disabled={!pages || saving || loading || !dirty}
          >
            {saving ? 'Saving…' : 'Save access'}
          </button>
        </div>
      </footer>
    </section>
  );
}
