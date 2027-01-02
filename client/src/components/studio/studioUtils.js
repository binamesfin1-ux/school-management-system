// Shared helpers for the BnexusAI Learning Studio. Kept framework-free so both
// the page and the sub-components can use them.

export const MODES = [
  { value: 'tutor', label: 'AI Tutor', hint: 'Focused, step-by-step tutoring' },
  { value: 'chat', label: 'AI Chat', hint: 'Broader EduOS One assistant' }
];

export const TUTOR_MODES = [
  { value: 'explain', label: 'Explain it to me' },
  { value: 'hint', label: 'Just a hint' },
  { value: 'solve', label: 'Solve it step by step' }
];

export const DIFFICULTIES = ['Beginner', 'Intermediate', 'Advanced'];

export const STYLES = [
  { value: 'simple', label: 'Simple Explanation' },
  { value: 'step', label: 'Step by Step' },
  { value: 'examples', label: 'Examples First' },
  { value: 'exam', label: 'Exam Preparation' },
  { value: 'challenge', label: 'Challenge Me' }
];

// Turn a chosen explanation style into the tutor mode + a phrasing prefix the
// student's question is wrapped in, so the same /ai/tutor endpoint produces the
// requested shape without a second AI system.
export function styleToRequest(style) {
  switch (style) {
    case 'step': return { mode: 'solve', prefix: 'Explain this step by step, numbering each step: ' };
    case 'examples': return { mode: 'explain', prefix: 'Start with a concrete worked example, then explain the idea behind it: ' };
    case 'exam': return { mode: 'solve', prefix: 'Answer as exam preparation — show the method, the working and the final answer, and note common mistakes: ' };
    case 'challenge': return { mode: 'hint', prefix: 'Challenge me: give hints and guiding questions rather than the full answer, then ask me to continue: ' };
    case 'simple':
    default: return { mode: 'explain', prefix: '' };
  }
}

// Contextual follow-up requests shown under an AI answer. Each sends a REAL
// request back through /ai/tutor, keeping the conversation history.
export const FOLLOW_UPS = [
  { key: 'simpler', label: 'Explain More Simply', icon: 'sparkles', mode: 'explain', ask: 'Explain that again more simply and slowly, as if I am hearing it for the first time.' },
  { key: 'hint', label: 'Give Me a Hint', icon: 'helpCircle', mode: 'hint', ask: 'Give me one gentle hint about that, without giving the answer.' },
  { key: 'another', label: 'Show Another Example', icon: 'layers', mode: 'explain', ask: 'Show me another worked example of the same idea, a bit different from the last one.' },
  { key: 'continue', label: 'Continue Step by Step', icon: 'chevronRight', mode: 'solve', ask: 'Continue the last problem step by step from where you left off.' },
  { key: 'test', label: 'Test My Understanding', icon: 'clipboardList', mode: 'explain', ask: 'Ask me two quick questions to check whether I understood that. Wait for my answers before revealing the solutions.' },
  { key: 'summarize', label: 'Summarize This', icon: 'fileText', mode: 'explain', ask: 'Summarize the key points of your last answer in a short bulleted list.' }
];

// The availability indicator is driven by the real /ai/status probe.
export function statusMeta(status, { checking = false, requestFailed = false } = {}) {
  if (requestFailed) {
    return {
      key: 'request-failed', tone: 'danger', label: 'Request failed',
      detail: 'Your last request could not be completed. Your question is kept — try again.'
    };
  }
  if (checking || !status) {
    return { key: 'connecting', tone: 'info', label: 'Connecting…', detail: 'Checking the BnexusAI service.' };
  }
  if (status.online && status.hasModel) {
    return { key: 'connected', tone: 'success', label: 'Connected', detail: 'BnexusAI is ready.' };
  }
  if (status.online && !status.hasModel) {
    return {
      key: 'model', tone: 'warning', label: 'Model unavailable',
      detail: 'BnexusAI is reachable but the selected model is not available. Pick another model or check the server configuration.'
    };
  }
  return {
    key: 'unavailable', tone: 'warning', label: 'Temporarily unavailable',
    detail: 'The BnexusAI service could not be reached. Your work is safe — retry when it is back.'
  };
}

export const TONE_VAR = {
  success: 'var(--accent)',
  warning: 'var(--amber)',
  danger: 'var(--danger)',
  info: 'var(--primary)'
};

// ---- Conversation store (per signed-in user, local to this browser) ---------
// The Studio keeps conversations in the browser, exactly like the existing AI
// Chat, so a reload does not throw work away. Only the signed-in user's key is
// ever read.
const storeKey = (prefix) => `bnexus_studio_${prefix}`;

export function loadStudio(prefix) {
  try {
    const raw = JSON.parse(localStorage.getItem(storeKey(prefix)) || 'null');
    if (raw && Array.isArray(raw.conversations)) {
      const conversations = raw.conversations
        .filter(c => c && typeof c === 'object' && Array.isArray(c.messages))
        .map(c => ({
          id: typeof c.id === 'string' && c.id ? c.id : `c_${Math.random().toString(36).slice(2, 8)}`,
          title: typeof c.title === 'string' ? c.title : '',
          subject: typeof c.subject === 'string' ? c.subject : '',
          messages: c.messages.filter(m => m && (m.role === 'me' || m.role === 'ai') && typeof m.text === 'string'),
          updatedAt: Number(c.updatedAt) || 0
        }));
      const current = typeof raw.current === 'string' && conversations.some(c => c.id === raw.current)
        ? raw.current
        : (conversations[0]?.id || null);
      return { conversations, current };
    }
  } catch { /* storage blocked or junk */ }
  return { conversations: [], current: null };
}

export function persistStudio(prefix, conversations, current) {
  try {
    localStorage.setItem(storeKey(prefix), JSON.stringify({ conversations, current }));
  } catch { /* quota or private mode */ }
}

export function conversationTitle(conv) {
  if (conv.title) return conv.title;
  const first = conv.messages.find(m => m.role === 'me');
  return (first ? String(first.text).slice(0, 48) : '') || 'New conversation';
}

export function relativeTime(ts) {
  if (!ts) return '';
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.round(hrs / 24);
  if (days < 7) return `${days}d ago`;
  return new Date(ts).toLocaleDateString();
}

// Suggested prompt cards. Personalised with the student's subject when known;
// clicking one prefills the composer and never auto-sends.
export function suggestPrompts(subject) {
  const s = subject ? subject : 'a topic';
  return [
    { key: 'explain', icon: 'bookOpen', title: 'Explain a Difficult Topic', prompt: `Explain ${s === 'a topic' ? 'a topic I find difficult' : s} in a way I can actually understand.` },
    { key: 'solve', icon: 'activity', title: 'Solve a Problem Step by Step', prompt: `Help me solve a ${s} problem step by step.` },
    { key: 'quiz', icon: 'clipboardList', title: 'Create a Practice Quiz', prompt: `Create a short practice quiz for ${s}.` },
    { key: 'exam', icon: 'calendar', title: 'Prepare for an Exam', prompt: `Help me prepare for my ${s} exam.` },
    { key: 'summarize', icon: 'fileText', title: 'Summarize a Chapter', prompt: `Summarize the key points of a ${s} chapter for revision.` },
    { key: 'mistakes', icon: 'alertCircle', title: 'Find My Mistakes', prompt: `I keep making mistakes in ${s}. Help me find out why.` }
  ];
}

export function chipList(items) {
  return (items || []).filter(Boolean);
}
