import { useState, useEffect } from 'react';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import BnexusChat from '../../components/BnexusChat';
import Markdown from '../../components/studio/Markdown';
import HtmlMath from '../../components/HtmlMath';
import { sanitizeHtml } from '../../utils/sanitizeHtml';
import '../pages.css';

const TABS = [
  { key: 'chat', label: 'AI Chat' },
  { key: 'lesson', label: 'Lesson Plan' },
  { key: 'feedback', label: 'Grading Feedback' },
  { key: 'insights', label: 'Performance Insights' }
];

// Each role only sees the tools it is meant to use. Directors keep the two
// oversight tools (chat and performance insights); teachers get the classroom
// helpers (lesson plans and grading feedback). Notes summarising and translation
// belong to the student workspace, so they are never offered here.
const ROLE_TABS = {
  admin: ['chat', 'insights'],
  director: ['chat', 'insights'],
  homeroom_teacher: ['chat', 'lesson', 'feedback'],
  subject_teacher: ['chat', 'lesson', 'feedback'],
  academics: ['chat', 'insights'],
  registrar: ['chat'],
  cafeteria_manager: ['chat']
};

const ROLE_BLURB = {
  admin: 'Ask BnexusAI anything, or review school performance insights.',
  director: 'Ask BnexusAI anything, or review school performance insights.',
  homeroom_teacher: 'Ask BnexusAI anything, build a lesson plan, or grade student work with feedback.',
  subject_teacher: 'Ask BnexusAI anything, build a lesson plan, or grade student work with feedback.'
};

export default function AITools() {
  const { session } = useAuth();
  const role = session?.role;
  const allowedKeys = ROLE_TABS[role] || ['chat'];
  const tabs = TABS.filter(t => allowedKeys.includes(t.key));
  const [tab, setTab] = useState('chat');
  const [model, setModel] = useState('');
  const [aiStatus, setAiStatus] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  // Lesson plan form
  const [lp, setLp] = useState({ subject: '', grade: '', topic: '', duration: 40 });
  const [lpTable, setLpTable] = useState('');

  // Feedback form
  const [fb, setFb] = useState({ question: '', studentAnswer: '', rubric: '' });
  const [fbOut, setFbOut] = useState(null);

  // Insights form
  const [inFocus, setInFocus] = useState('overview');
  const [inGrade, setInGrade] = useState('');
  const [inSection, setInSection] = useState('');
  const [inOut, setInOut] = useState('');

  useEffect(() => {
    api.get('/ai/status').then(res => setAiStatus(res.data)).catch(() => {});
  }, []);

  const offline = aiStatus && !aiStatus.online;

  const run = async (fn) => {
    setError('');
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      setError(e.response?.data?.error || 'Request failed. Please try again.');
    }
    setBusy(false);
  };

  const downloadHtml = (html, name) => {
    const blob = new Blob([html], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="page fade-in ai-page ai-tools-page">
      <header className="ai-tools-topbar">
        <div className="ai-tools-heading">
          <h2 className="ai-tools-title">AI Tools</h2>
          <p className="ai-tools-blurb">
            {ROLE_BLURB[role] || 'Ask the BnexusAI assistant anything.'}
            {offline && ' The AI is currently offline.'}
          </p>
        </div>
        <div className="ai-tools-tabs" role="tablist" aria-label="AI tools">
          {tabs.map(t => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={tab === t.key}
              className={`ai-tools-tab${tab === t.key ? ' is-active' : ''}`}
              onClick={() => setTab(t.key)}
            >
              {t.label}
            </button>
          ))}
        </div>
      </header>

      {tab === 'chat' && (
        <div className="ai-tools-chat">
          <BnexusChat
            userType="admin"
            keyPrefix={`${session?.school_id || 'school'}_admin_${session?.admin_id || 'none'}`}
            model={model}
            embedded
            onModelChange={setModel}
          />
        </div>
      )}

      {tab !== 'chat' && (
      <div className="ai-tools-body">
      {tab === 'lesson' && (
        <div className="glass card" style={{ marginBottom: 16 }}>
          <div className="panel-title">Generate a Lesson Plan</div>
          <div className="flex flex-wrap gap-4" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: 1, minWidth: 160 }}>
              <label className="ai-label">Subject</label>
              <input value={lp.subject} onChange={e => setLp({ ...lp, subject: e.target.value })} placeholder="e.g. English" />
            </div>
            <div style={{ width: 120 }}>
              <label className="ai-label">Grade</label>
              <input value={lp.grade} onChange={e => setLp({ ...lp, grade: e.target.value })} placeholder="e.g. 9" />
            </div>
            <div style={{ width: 140 }}>
              <label className="ai-label">Duration (min)</label>
              <input type="number" min={15} max={120} value={lp.duration} onChange={e => setLp({ ...lp, duration: e.target.value })} />
            </div>
            <div style={{ flex: 1, minWidth: 200 }}>
              <label className="ai-label">Topic</label>
              <input value={lp.topic} onChange={e => setLp({ ...lp, topic: e.target.value })} placeholder="e.g. Active and passive voice" />
            </div>
            <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => {
              const res = await api.post('/ai/lesson-plan', { ...lp, duration: Number(lp.duration) || 40 });
              setLpTable(res.data.table);
              setLp({ subject: '', grade: '', topic: '', duration: 40 });
            })}>
              {busy ? 'Generating…' : 'Generate plan'}
            </button>
          </div>
          {lpTable && (
            <>
              <div style={{ marginTop: 16 }}><HtmlMath html={sanitizeHtml(lpTable)} /></div>
              <button className="btn btn-outline btn-sm" style={{ marginTop: 12 }} onClick={() => downloadHtml(lpTable, 'lesson-plan.html')}>Download as HTML</button>
            </>
          )}
        </div>
      )}

      {tab === 'feedback' && (
        <div className="glass card" style={{ marginBottom: 16 }}>
          <div className="panel-title">Grading Feedback</div>
          <div style={{ marginBottom: 10 }}>
            <label className="ai-label">Question</label>
            <textarea rows={2} value={fb.question} onChange={e => setFb({ ...fb, question: e.target.value })} placeholder="The question the student was asked…" style={{ width: '100%' }} />
          </div>
          <div style={{ marginBottom: 10 }}>
            <label className="ai-label">Student's answer</label>
            <textarea rows={4} value={fb.studentAnswer} onChange={e => setFb({ ...fb, studentAnswer: e.target.value })} placeholder="Paste the student's work here…" style={{ width: '100%' }} />
          </div>
          <div style={{ marginBottom: 10 }}>
            <label className="ai-label">Marking guide (optional)</label>
            <input value={fb.rubric} onChange={e => setFb({ ...fb, rubric: e.target.value })} placeholder="e.g. 10 marks: correct answer 6, workings 3, clarity 1" />
          </div>
          <button className="btn btn-primary" disabled={busy || !fb.studentAnswer.trim()} onClick={() => run(async () => {
            const res = await api.post('/ai/feedback', fb);
            setFbOut(res.data.feedback);
            setFb({ question: '', studentAnswer: '', rubric: '' });
          })}>
            {busy ? 'Grading…' : 'Get feedback'}
          </button>
          {fbOut && (
            <div style={{ marginTop: 16, display: 'flex', flexDirection: 'column', gap: 10 }}>
              <div className="ai-fb-row">
                <span style={{ opacity: .7 }}>Suggested score</span>
                <strong>{fbOut.score}/10</strong>
              </div>
              <div className="ai-fb-row"><span style={{ opacity: .7 }}>Strengths</span><span><Markdown inline>{fbOut.strengths}</Markdown></span></div>
              <div className="ai-fb-row"><span style={{ opacity: .7 }}>Improve</span><span><Markdown inline>{fbOut.improvements}</Markdown></span></div>
              <div className="ai-fb-row"><span style={{ opacity: .7 }}>Suggestion</span><span><Markdown inline>{fbOut.suggestion}</Markdown></span></div>
            </div>
          )}
        </div>
      )}

      {tab === 'insights' && (
        <div className="glass card" style={{ marginBottom: 16 }}>
          <div className="panel-title">Performance Insights</div>
          <p style={{ fontSize: 13, color: 'var(--text-muted)', margin: '0 0 10px' }}>
            BnexusAI reads the school's real marks and explains what the data shows.
          </p>
          <div className="flex flex-wrap gap-4" style={{ alignItems: 'flex-end' }}>
            <div style={{ width: 220 }}>
              <label className="ai-label">What do you want?</label>
              <select value={inFocus} onChange={e => setInFocus(e.target.value)}>
                <option value="overview">Overview + recommendation</option>
                <option value="atrisk">At-risk students + actions</option>
              </select>
            </div>
            <div style={{ width: 120 }}>
              <label className="ai-label">Grade (optional)</label>
              <input value={inGrade} onChange={e => setInGrade(e.target.value)} placeholder="e.g. 11" />
            </div>
            <div style={{ width: 120 }}>
              <label className="ai-label">Section (optional)</label>
              <input value={inSection} onChange={e => setInSection(e.target.value)} placeholder="e.g. A" />
            </div>
            <button className="btn btn-primary" disabled={busy} onClick={() => run(async () => {
              const res = await api.post('/ai/insights', { focus: inFocus, grade: inGrade, section: inSection });
              setInOut(res.data.reply);
            })}>
              {busy ? 'Analysing…' : 'Run analysis'}
            </button>
          </div>
          {inOut && (
            <div style={{ marginTop: 16, padding: 14, borderRadius: 10, background: 'rgba(255,255,255,.06)', fontSize: 14, lineHeight: 1.6 }}>
              <Markdown>{inOut}</Markdown>
            </div>
          )}
        </div>
      )}

      {error && <div className="error-text">{error}</div>}
      </div>
      )}
    </div>
  );
}