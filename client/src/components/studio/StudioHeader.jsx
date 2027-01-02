import Icon from '../Icon';
import { MODES } from './studioUtils';

// Slim one-page top bar. The conversation gets the whole page: mode, history,
// study kit and new-chat live here as compact controls, while model, subject
// and connection status sit with the composer.
export default function StudioHeader({
  mode, onMode, onToggleHistory, historyOpen, savedCount,
  onToggleLibrary, libraryOpen, onNewChat, studentName
}) {
  return (
    <header className="studio-topbar">
      <div className="studio-topbar-brand" title={studentName ? `Hi, ${studentName}` : 'BnexusAI Learning Studio'}>
        <span className="studio-topbar-logo" aria-hidden="true">N</span>
        <span className="studio-topbar-name">BnexusAI</span>
      </div>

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

      <div className="studio-topbar-actions">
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
        <button type="button" className="btn btn-primary btn-sm studio-topbar-new" onClick={onNewChat} title="New conversation">
          <Icon name="plus" size={14} /> <span>New</span>
        </button>
      </div>
    </header>
  );
}
