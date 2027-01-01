import Icon from '../Icon';

// Empty-state starting points, split into two clear groups instead of one long
// wall of identical cards: four main ways to begin, then a compact row of extra
// tools. "Ask" cards prefill the composer (nothing is sent until the student
// submits); tool cards open the matching modal.
export default function SuggestedPrompts({ subject, onPrompt, onTool }) {
  const s = subject || 'a topic';
  const starters = [
    {
      key: 'explain', icon: 'bookOpen', tone: 'blue', title: 'Explain a topic',
      body: `Break down ${s} into clear, simple steps.`,
      prompt: `Explain ${subject || 'a topic I find difficult'} in a way I can understand.`
    },
    {
      key: 'solve', icon: 'activity', tone: 'green', title: 'Solve a problem',
      body: 'Work through it together, one step at a time.',
      prompt: `Help me solve a ${subject || 'maths'} problem step by step.`
    },
    {
      key: 'quiz', icon: 'clipboardList', tone: 'purple', title: 'Practice quiz',
      body: 'Test yourself with questions made for your level.',
      tool: 'quiz'
    },
    {
      key: 'exam_plan', icon: 'calendar', tone: 'amber', title: 'Exam plan',
      body: 'Get a revision plan built around your exam.',
      tool: 'exam_plan'
    }
  ];

  const moreTools = [
    { key: 'summarize', icon: 'fileText', label: 'Summarise notes', tool: 'summarize' },
    { key: 'flashcards', icon: 'layers', label: 'Flashcards', tool: 'flashcards' },
    { key: 'explain_mistake', icon: 'alertCircle', label: 'Explain a mistake', tool: 'explain_mistake' },
    { key: 'translate', icon: 'globe', label: 'Translate', tool: 'translate' },
    { key: 'study_session', icon: 'clock', label: 'Study coach', tool: 'study_session' }
  ];

  return (
    <div className="studio-starters">
      <div className="studio-starter-grid">
        {starters.map(c => (
          <button
            key={c.key}
            type="button"
            className={`studio-suggest-card tone-${c.tone}`}
            onClick={() => (c.tool ? onTool(c.tool) : onPrompt(c.prompt))}
          >
            <span className="studio-suggest-icon"><Icon name={c.icon} size={18} /></span>
            <span className="studio-suggest-copy">
              <span className="studio-suggest-title">{c.title}</span>
              <span className="studio-suggest-body">{c.body}</span>
            </span>
          </button>
        ))}
      </div>

      <div className="studio-more-tools">
        <span className="studio-more-tools-label">More tools</span>
        <div className="studio-more-tools-row">
          {moreTools.map(t => (
            <button
              key={t.key}
              type="button"
              className="studio-tool-chip"
              onClick={() => onTool(t.tool)}
            >
              <Icon name={t.icon} size={14} /> {t.label}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
