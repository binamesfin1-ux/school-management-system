import Icon from '../Icon';
import ModelSelector from '../ModelSelector';
import { MODES, TONE_VAR } from './studioUtils';

// Friendly studio hero: a greeting for the student, the live BnexusAI
// availability badge, and the few controls that apply to the whole workspace.
// Subject/topic and study preferences live in the slim focus bar below so the
// header stays calm and easy to scan.
export default function StudioHeader({
  status, checking, onRetryStatus, mode, onMode,
  onModel, onToggleHistory, historyOpen, savedCount, onToggleLibrary,
  libraryOpen, onNewChat, studentName
}) {
  const tone = TONE_VAR[status.tone] || 'var(--text-muted)';
  const greeting = studentName ? `Hi, ${studentName}` : 'Welcome back';

  return (
    <header className="studio-hero">
      <div className="studio-hero-main">
        <span className="studio-hero-logo" aria-hidden="true">N</span>
        <div className="studio-hero-copy">
          <span className="studio-kicker">BnexusAI · Learning Studio</span>
          <h1>{greeting}</h1>
          <p>Ask a question, practise a topic, or turn your notes into a study plan.</p>
        </div>
      </div>

      <div className="studio-hero-side">
        <div className="studio-hero-row">
          <button
            type="button"
            className={`studio-status studio-status-${status.tone}`}
            onClick={onRetryStatus}
            title={`${status.label} — ${status.detail} Click to check again.`}
            aria-live="polite"
          >
            <span className="studio-status-dot" style={{ background: tone }} />
            <span className="studio-status-text">
              <strong>{status.label}</strong>
              <small>{status.detail}</small>
            </span>
            <Icon name="refresh" size={13} className={checking ? 'studio-spin' : ''} />
          </button>

          <div className="studio-model"><ModelSelector onChange={onModel} label="Model" /></div>
        </div>

        <div className="studio-hero-row studio-hero-row-tight">
          <div className="studio-mode" role="tablist" aria-label="Studio mode">
            {MODES.map(m => (
              <button
                key={m.value}
                type="button"
                role="tab"
                aria-selected={mode === m.value}
                className={mode === m.value ? 'is-active' : ''}
                onClick={() => onMode(m.value)}
                title={m.hint}
              >
                <Icon name={m.value === 'tutor' ? 'bookOpen' : 'bot'} size={15} /> {m.label}
              </button>
            ))}
          </div>

          <div className="studio-hero-actions">
            <button
              type="button"
              className={`studio-ghost-btn${historyOpen ? ' is-active' : ''}`}
              onClick={onToggleHistory}
              aria-pressed={historyOpen}
              title="Your recent conversations"
            >
              <Icon name="history" size={15} /> <span>History</span>
            </button>
            <button
              type="button"
              className={`studio-ghost-btn${libraryOpen ? ' is-active' : ''}`}
              onClick={onToggleLibrary}
              aria-pressed={libraryOpen}
              title="Study settings, tools and saved work"
            >
              <Icon name="star" size={15} /> <span>Study kit{savedCount ? ` · ${savedCount}` : ''}</span>
            </button>
            <button type="button" className="btn btn-primary btn-sm" onClick={onNewChat}>
              <Icon name="plus" size={14} /> New
            </button>
          </div>
        </div>
      </div>
    </header>
  );
}
