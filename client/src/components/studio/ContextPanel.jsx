import Icon from '../Icon';
import { DIFFICULTIES, STYLES } from './studioUtils';

const TOOLS = [
  { key: 'quiz', icon: 'clipboardList', label: 'Quiz' },
  { key: 'explain_mistake', icon: 'alertCircle', label: 'My mistake' },
  { key: 'summarize', icon: 'fileText', label: 'Summarise' },
  { key: 'flashcards', icon: 'layers', label: 'Flashcards' },
  { key: 'exam_plan', icon: 'calendar', label: 'Exam coach' },
  { key: 'study_session', icon: 'activity', label: 'Study coach' }
];

const KIND_ICON = {
  flashcards: 'layers', quiz: 'clipboardList', summary: 'fileText',
  plan: 'calendar', explanation: 'alertCircle', note: 'fileText', translation: 'globe'
};

function Section({ title, action, children }) {
  return (
    <section className="studio-panel-section">
      <div className="studio-panel-head">
        <h3>{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

// Right-hand "Study kit": a short set of preferences that shape tutor replies,
// quick access to every learning tool, and the student's saved library and
// activity summary. Hidden by default so the workspace stays focused.
export default function ContextPanel({
  open, context, topic, onTopic, grade, onGrade,
  difficulty, onDifficulty, style, onStyle, onTool,
  saved, onOpenSaved, onDeleteSaved, insights, onClose
}) {
  const student = context?.student;

  return (
    <aside className={`studio-panel${open ? ' is-open' : ''}`} aria-label="Study kit">
      <div className="studio-panel-head studio-panel-title">
        <div>
          <h3>Study kit</h3>
          <p>Shape your answers, open a tool, find saved work.</p>
        </div>
        <button type="button" className="studio-icon-btn" onClick={onClose} aria-label="Hide study kit"><Icon name="x" size={16} /></button>
      </div>

      {student && (
        <div className="studio-identity">
          <Icon name="user" size={16} />
          <span>{student.name}{student.grade ? ` · Grade ${student.grade}` : ''}{student.stream ? ` · ${student.stream}` : ''}</span>
        </div>
      )}

      <Section title="How should I explain?">
        <label className="studio-field">
          <span>Topic (optional)</span>
          <input value={topic} onChange={e => onTopic(e.target.value)} placeholder="e.g. Fractions" />
        </label>
        <div className="studio-field">
          <span>Explanation style</span>
          <div className="studio-pills" role="group" aria-label="Explanation style">
            {STYLES.map(s => (
              <button
                key={s.value}
                type="button"
                className={`studio-pill${style === s.value ? ' is-active' : ''}`}
                onClick={() => onStyle(s.value)}
                aria-pressed={style === s.value}
              >
                {s.label}
              </button>
            ))}
          </div>
        </div>
        <div className="studio-field">
          <span>Pace</span>
          <div className="studio-pills" role="group" aria-label="Difficulty">
            {DIFFICULTIES.map(d => (
              <button
                key={d}
                type="button"
                className={`studio-pill${difficulty === d ? ' is-active' : ''}`}
                onClick={() => onDifficulty(d)}
                aria-pressed={difficulty === d}
              >
                {d}
              </button>
            ))}
          </div>
        </div>
        <label className="studio-field studio-field-narrow">
          <span>Grade</span>
          <input value={grade} onChange={e => onGrade(e.target.value)} inputMode="numeric" placeholder="e.g. 11" />
        </label>
      </Section>

      <Section title="Learning tools">
        <div className="studio-tools">
          {TOOLS.map(t => (
            <button key={t.key} type="button" className="studio-tool-tile" onClick={() => onTool(t.key)}>
              <Icon name={t.icon} size={17} />
              <span>{t.label}</span>
            </button>
          ))}
        </div>
      </Section>

      <Section title={`Saved library${saved.length ? ` · ${saved.length}` : ''}`}>
        {saved.length === 0
          ? <p className="text-muted studio-panel-empty">Answers, summaries, flashcards and plans you save will appear here.</p>
          : (
            <ul className="studio-saved">
              {saved.map(item => (
                <li key={item._id} className="studio-saved-item">
                  <button type="button" className="studio-saved-open" onClick={() => onOpenSaved(item)}>
                    <Icon name={KIND_ICON[item.kind] || 'fileText'} size={15} />
                    <span>
                      <strong>{item.title}</strong>
                      <small>{[item.subject, item.topic].filter(Boolean).join(' · ') || item.kind}</small>
                    </span>
                  </button>
                  <button type="button" className="studio-icon-btn studio-danger" onClick={() => onDeleteSaved(item._id)} aria-label="Remove"><Icon name="trash" size={14} /></button>
                </li>
              ))}
            </ul>
          )}
      </Section>

      <Section title="Your activity">
        <div className="studio-insights">
          <div className="studio-insight"><strong>{insights.subjectsStudied}</strong><span>subjects touched</span></div>
          <div className="studio-insight"><strong>{insights.messages}</strong><span>questions asked</span></div>
          <div className="studio-insight"><strong>{insights.quizzes}</strong><span>practice quizzes</span></div>
          <div className="studio-insight"><strong>{insights.savedCount}</strong><span>saved items</span></div>
        </div>
        {insights.topSubject && <p className="studio-insight-note">Most active: <strong>{insights.topSubject}</strong></p>}
      </Section>

      <p className="studio-panel-disclaimer">
        <Icon name="lock" size={12} /> Everything here stays in your own account. Practice results never change your official marks.
      </p>
    </aside>
  );
}
