import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../../components/Icon';
import AISettingsPanel from './AISettingsPanel';

function formatWhen(value) {
  if (!value) return 'Not recorded yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not recorded yet';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

export default function AdvancedPanel({ school, session, stats, subjects, lastSaved, isDirector, base, onSaved }) {
  const duplicateGroups = useMemo(() => {
    const groups = new Map();
    for (const subject of subjects) {
      const key = [
        String(subject.name || '').trim().toLowerCase(),
        String(subject.gradeLevel || ''),
        String(subject.stream || '').trim().toLowerCase()
      ].join('|');
      const group = groups.get(key) || { name: subject.name, grade: subject.gradeLevel, stream: subject.stream || '', count: 0 };
      group.count += 1;
      groups.set(key, group);
    }
    return [...groups.values()].filter((group) => group.count > 1);
  }, [subjects]);

  return (
    <section className="set-section" aria-labelledby="set-advanced-title">
      <header className="set-section-head">
        <div>
          <span className="set-eyebrow">Reference</span>
          <h2 id="set-advanced-title">Advanced configuration</h2>
          <p>Read-only school details, configuration health and links to settings that live on their own pages.</p>
        </div>
      </header>

      <div className="set-card">
        <div className="set-card-head">
          <div>
            <h3>School record</h3>
            <p>These values identify the workspace this Settings page is editing.</p>
          </div>
        </div>
        <dl className="set-facts">
          <div>
            <dt>School</dt>
            <dd>{school?.name || 'Loading…'}</dd>
          </div>
          <div>
            <dt>School code</dt>
            <dd>{school?.code || 'Not set'}</dd>
          </div>
          <div>
            <dt>School identifier</dt>
            <dd className="set-mono">{session?.school_id || '—'}</dd>
          </div>
          <div>
            <dt>Configured grades</dt>
            <dd>{stats?.configuredGrades ?? 0} of 12 saved</dd>
          </div>
          <div>
            <dt>Subject configurations</dt>
            <dd>{stats?.subjects ?? subjects.length}</dd>
          </div>
          <div>
            <dt>Last settings change</dt>
            <dd>{formatWhen(lastSaved?.at)}</dd>
          </div>
        </dl>
      </div>

      <div className="set-card">
        <div className="set-card-head">
          <div>
            <h3>Configuration health</h3>
            <p>Checks that use the real subject catalogue. Nothing here changes a setting.</p>
          </div>
          {duplicateGroups.length === 0
            ? <span className="set-pill set-pill-success"><Icon name="checkCircle" size={13} /> Healthy</span>
            : <span className="set-pill set-pill-amber"><Icon name="alert" size={13} /> {duplicateGroups.length} duplicate</span>}
        </div>
        {duplicateGroups.length === 0 ? (
          <div className="set-health-ok">
            <Icon name="checkCircle" size={18} />
            <span>No duplicate subject configurations were found for the same name, grade and stream.</span>
          </div>
        ) : (
          <ul className="set-health-list">
            {duplicateGroups.map((group) => (
              <li key={`${group.name}-${group.grade}-${group.stream}`}>
                <Icon name="alert" size={15} />
                <span>
                  <strong>{group.name}</strong> — Grade {group.grade}, {group.stream || 'General'} appears{' '}
                  {group.count} times. Resolve it in the curriculum page before it affects reports.
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {isDirector && base === '/admin' && (
        <AISettingsPanel onSaved={onSaved} />
      )}

      <div className="set-card">
        <div className="set-card-head">
          <div>
            <h3>Related configuration</h3>
            <p>Existing school settings that intentionally live on their own page.</p>
          </div>
        </div>
        <div className="set-links">
          <Link className="set-link-card" to={`${base}/report-cards`}>
            <span className="set-link-icon"><Icon name="fileText" size={18} /></span>
            <span>
              <strong>Report card template</strong>
              <small>Choose what appears on printed report cards.</small>
            </span>
            <Icon name="chevronRight" size={16} />
          </Link>
          {isDirector && base === '/admin' && (
            <Link className="set-link-card" to="/academics/dashboard">
              <span className="set-link-icon"><Icon name="book" size={18} /></span>
              <span>
                <strong>Director workspace access</strong>
                <small>The academic coordinator chooses which workspace pages you can open.</small>
              </span>
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
          {isDirector && base === '/admin' && (
            <Link className="set-link-card" to="/admin/activity">
              <span className="set-link-icon"><Icon name="history" size={18} /></span>
              <span>
                <strong>Activity log</strong>
                <small>See every saved configuration change in the audit trail.</small>
              </span>
              <Icon name="chevronRight" size={16} />
            </Link>
          )}
        </div>
      </div>
    </section>
  );
}
