import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { authHeaders } from '../../api';
import { useAuth } from '../../context/AuthContext';
import BnexusChat from '../../components/BnexusChat';
import Modal from '../../components/ui/Modal';
import Icon from '../../components/Icon';
import ModelSelector from '../../components/ModelSelector';
import Markdown from '../../components/studio/Markdown';
import StudioHeader from '../../components/studio/StudioHeader';
import HistorySidebar from '../../components/studio/HistorySidebar';
import ContextPanel from '../../components/studio/ContextPanel';
import MessageBubble from '../../components/studio/MessageBubble';
import Composer from '../../components/studio/Composer';
import ConnectionBadge from '../../components/studio/ConnectionBadge';
import SuggestedPrompts from '../../components/studio/SuggestedPrompts';
import ToolModal from '../../components/studio/ToolModal';
import { loadStudio, persistStudio, styleToRequest, STYLES } from '../../components/studio/studioUtils';
import '../pages.css';
import '../../components/studio/studio.css';

function newId() {
  return `c_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

// Pair up the thread into question/answer history for the tutor endpoint. Only
// complete me/ai pairs are sent, oldest first, and the server caps how much it
// forwards on.
function buildPairs(messages) {
  const pairs = [];
  for (let i = 0; i + 1 < messages.length; i += 2) {
    if (messages[i].role === 'me' && messages[i + 1].role === 'ai') {
      pairs.push({
        question: messages[i].text.split('\n')[0].slice(0, 200),
        answer: messages[i + 1].text.slice(0, 500)
      });
    }
  }
  return pairs;
}

export default function AiTutor() {
  const { session } = useAuth();
  const [searchParams] = useSearchParams();
  const keyPrefix = `${session?.school_id || 'school'}_student_${session?.student_id || 'none'}`;

  const [store, setStore] = useState(() => loadStudio(keyPrefix));
  const [view, setView] = useState('tutor');
  const [model, setModel] = useState('');

  const [context, setContext] = useState(null);
  const [saved, setSaved] = useState([]);

  const [subject, setSubject] = useState('');
  const [grade, setGrade] = useState('');
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('Intermediate');
  const [style, setStyle] = useState('step');

  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [error, setError] = useState('');
  const [requestFailed, setRequestFailed] = useState(false);
  const [aiStatus, setAiStatus] = useState(null);
  const [statusChecking, setStatusChecking] = useState(true);

  const [historyOpen, setHistoryOpen] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [tool, setTool] = useState(null);
  const [viewingSaved, setViewingSaved] = useState(null);

  const endRef = useRef(null);
  const controllerRef = useRef(null);
  const partialRef = useRef('');
  const composerFocusRef = useRef(null);

  const current = store.conversations.find(c => c.id === store.current) || null;
  const messages = current?.messages || [];

  useEffect(() => { persistStudio(keyPrefix, store.conversations, store.current); }, [keyPrefix, store]);

  const loadStatus = useCallback(() => {
    setStatusChecking(true);
    api.get('/ai/status')
      .then(res => setAiStatus(res.data))
      .catch(() => setAiStatus({ online: false }))
      .finally(() => setStatusChecking(false));
  }, []);
  useEffect(() => { loadStatus(); }, [loadStatus]);

  useEffect(() => {
    api.get('/studio/context').then(res => {
      setContext(res.data);
      const first = res.data.subjects?.[0]?.name;
      setSubject(prev => prev || first || '');
      setGrade(prev => prev || (res.data.student?.grade ? String(res.data.student.grade) : ''));
    }).catch(() => {});
    api.get('/studio/saved').then(res => setSaved(res.data.items || [])).catch(() => {});
  }, []);

  // Practice Arena links here with the topic it just assessed. Pre-filling the
  // context (and the question) makes "Review this topic with BnexusAI" a real
  // hand-off rather than a blank tutor page.
  useEffect(() => {
    const subjectParam = searchParams.get('subject');
    const topicParam = searchParams.get('topic');
    const questionParam = searchParams.get('q');
    if (subjectParam) setSubject(subjectParam.slice(0, 80));
    if (topicParam) setTopic(topicParam.slice(0, 120));
    if (questionParam) setQuestion(questionParam.slice(0, 600));
  }, [searchParams]);

  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, busy, streamingText]);

  // Atomically update the active conversation. If none exists yet (a brand new
  // student who has never asked anything), one is created on first use.
  const mutateCurrent = useCallback((fn, seed = {}) => {
    setStore(s => {
      let { conversations, current: cur } = s;
      if (!cur) {
        cur = newId();
        conversations = [...conversations, { id: cur, title: '', subject: '', messages: [], updatedAt: Date.now(), ...seed }];
      }
      return {
        current: cur,
        conversations: conversations.map(c => c.id === cur
          ? { ...c, messages: typeof fn === 'function' ? fn(c.messages) : fn, updatedAt: Date.now() }
          : c)
      };
    });
  }, []);

  const runTutor = useCallback(async (asked, effectiveMode, pairs) => {
    setBusy(true);
    setStreamingText('');
    partialRef.current = '';
    const controller = new AbortController();
    controllerRef.current = controller;

    const base = api.defaults.baseURL.replace(/\/+$/, '');
    let watchdog = setTimeout(() => controller.abort(), 120000);
    const resetWatchdog = () => { clearTimeout(watchdog); watchdog = setTimeout(() => controller.abort(), 120000); };

    try {
      const text = await new Promise((resolve, reject) => {
        let finished = false;
        const finish = (fn, v) => { if (!finished) { finished = true; clearTimeout(watchdog); fn(v); } };
        let out = '';
        fetch(`${base}/ai/tutor`, {
          method: 'POST',
          credentials: 'include',
          headers: authHeaders({ 'Content-Type': 'application/json' }),
          signal: controller.signal,
          body: JSON.stringify({
            subject: subject.trim(), grade: grade.trim(), mode: effectiveMode,
            question: asked, history: pairs.slice(-6), stream: true
          })
        }).then(async (res) => {
          if (!res.ok || !res.body) {
            const body = await res.text().catch(() => '');
            const err = new Error(body || `HTTP ${res.status}`);
            err.offline = res.status === 503;
            err.response = { data: { error: body || 'BnexusAI could not answer right now. Please try again.' } };
            throw err;
          }
          const reader = res.body.getReader();
          const decoder = new TextDecoder();
          let pending = '';
          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            pending += decoder.decode(value, { stream: true });
            let sep;
            while ((sep = pending.indexOf('\n\n')) !== -1) {
              const ev = pending.slice(0, sep);
              pending = pending.slice(sep + 2);
              const line = ev.split('\n').find(l => l.startsWith('data: '));
              if (!line) continue;
              let obj;
              try { obj = JSON.parse(line.slice(6)); } catch { continue; }
              resetWatchdog();
              if (obj.type === 'token') { out += obj.delta || ''; partialRef.current = out; setStreamingText(out); }
              else if (obj.type === 'done') { finish(resolve, out); }
              else if (obj.type === 'error') {
                const err = new Error(obj.error || '');
                err.response = { data: { error: obj.error } };
                finish(reject, err);
              }
            }
          }
          finish(resolve, out);
        }).catch(err => finish(reject, err));
      });
      setRequestFailed(false);
      mutateCurrent(prev => [...prev, { role: 'ai', text, at: Date.now(), mode: effectiveMode }]);
    } catch (err) {
      if (controller.signal.aborted) {
        if (partialRef.current) mutateCurrent(prev => [...prev, { role: 'ai', text: partialRef.current, at: Date.now(), mode: effectiveMode }]);
      } else {
        setRequestFailed(true);
        setError(err.response?.data?.error || 'BnexusAI could not answer right now. Please try again.');
        mutateCurrent(prev => [...prev, { role: 'ai', text: err.response?.data?.error || 'BnexusAI could not answer right now. Please try again.', at: Date.now(), mode: effectiveMode, failed: true }]);
      }
    } finally {
      setBusy(false);
      setStreamingText('');
      controllerRef.current = null;
      loadStatus();
    }
  }, [subject, grade, mutateCurrent, loadStatus]);

  const send = useCallback(async ({ ask, mode: modeOverride, style: styleOverride } = {}) => {
    if (busy) return;
    const raw = String(ask ?? question).trim();
    if (!raw) return;
    if (!subject.trim()) { setError('Choose a subject first — it helps BnexusAI pitch the answer at your level.'); return; }
    setError('');
    setRequestFailed(false);

    const { mode: styleMode, prefix } = styleToRequest(styleOverride || style);
    const effectiveMode = modeOverride || styleMode;
    const asked = prefix ? `${prefix}${raw}` : raw;
    const pairs = buildPairs(messages);

    mutateCurrent(prev => {
      const next = [...prev, { role: 'me', text: raw, subject: subject.trim(), at: Date.now() }];
      return next;
    });
    setQuestion('');
    await runTutor(asked, effectiveMode, pairs);
  }, [busy, question, subject, style, messages, mutateCurrent, runTutor]);

  const regenerate = useCallback(async () => {
    if (busy) return;
    const lastUser = [...messages].reverse().find(m => m.role === 'me');
    if (!lastUser) return;
    const lastAI = [...messages].reverse().find(m => m.role === 'ai');
    const effectiveMode = lastAI?.mode || styleToRequest(style).mode;
    const trimmed = (() => {
      const arr = messages.slice();
      while (arr.length && arr[arr.length - 1].role === 'ai') arr.pop();
      return arr;
    })();
    const pairs = buildPairs(trimmed);
    mutateCurrent(() => trimmed);
    const { prefix } = styleToRequest(style);
    await runTutor(prefix ? `${prefix}${lastUser.text}` : lastUser.text, effectiveMode, pairs);
  }, [busy, messages, style, mutateCurrent, runTutor]);

  const stop = () => { if (controllerRef.current) controllerRef.current.abort(); };

  const newConversation = () => {
    const id = newId();
    setStore(s => ({
      current: id,
      conversations: [...s.conversations, { id, title: '', subject: '', messages: [], updatedAt: Date.now() }]
    }));
    setError('');
    setHistoryOpen(false);
  };

  const openConversation = (id) => { setStore(s => ({ ...s, current: id })); setError(''); setHistoryOpen(false); };

  const deleteConversation = (id) => {
    setStore(s => {
      const conversations = s.conversations.filter(c => c.id !== id);
      const current = s.current === id ? (conversations[0]?.id || null) : s.current;
      return { conversations, current };
    });
  };

  const renameConversation = (id, title) => {
    if (!title) return;
    setStore(s => ({ ...s, conversations: s.conversations.map(c => c.id === id ? { ...c, title } : c) }));
  };

  const saveItem = useCallback(async (fields) => {
    try {
      const res = await api.post('/studio/saved', fields);
      if (res.data?.item) setSaved(prev => [res.data.item, ...prev]);
    } catch { /* nothing saved; the student can try again */ }
  }, []);

  const deleteSaved = async (id) => {
    setSaved(prev => prev.filter(i => i._id !== id));
    try { await api.delete(`/studio/saved/${id}`); } catch { /* best effort */ }
  };

  const savedTexts = useMemo(() => new Set(saved.map(s => s.body).filter(Boolean)), [saved]);

  const insights = useMemo(() => {
    const subjects = new Set();
    let msgs = 0;
    store.conversations.forEach(c => c.messages.forEach(m => {
      if (m.role === 'me') { msgs += 1; if (m.subject) subjects.add(m.subject); }
    }));
    saved.forEach(s => { if (s.subject) subjects.add(s.subject); });
    const counts = {};
    saved.forEach(s => { if (s.subject) counts[s.subject] = (counts[s.subject] || 0) + 1; });
    const topSubject = Object.keys(counts).sort((a, b) => counts[b] - counts[a])[0] || [...subjects][0];
    return {
      subjectsStudied: subjects.size,
      savedCount: saved.length,
      quizzes: saved.filter(s => s.kind === 'quiz').length,
      messages: msgs,
      topSubject
    };
  }, [store.conversations, saved]);

  const subjects = context?.subjects || [];
  const lastAIIndex = (() => { for (let i = messages.length - 1; i >= 0; i--) if (messages[i].role === 'ai') return i; return -1; })();

  const connectionBadge = (
    <ConnectionBadge
      status={aiStatus}
      checking={statusChecking}
      requestFailed={requestFailed}
      onRetry={loadStatus}
    />
  );

  return (
    <div className="page fade-in ai-page studio">
      <StudioHeader
        mode={view}
        onMode={(m) => { setView(m); setError(''); setHistoryOpen(false); }}
        onToggleHistory={() => setHistoryOpen(o => !o)}
        historyOpen={historyOpen}
        savedCount={saved.length}
        onToggleLibrary={() => setPanelOpen(o => !o)}
        libraryOpen={panelOpen}
        onNewChat={newConversation}
        studentName={(context?.student?.name || '').trim().split(/\s+/)[0] || ''}
      />

      {view === 'chat' ? (
        <BnexusChat
          userType="student"
          keyPrefix={keyPrefix}
          model={model}
          embedded
          onModelChange={setModel}
          statusNode={connectionBadge}
        />
      ) : (
        <>
          <div className={`studio-shell${historyOpen ? ' with-history' : ''}${panelOpen ? ' with-panel' : ''}`}>
          {(historyOpen || panelOpen) && (
            <button
              type="button"
              className="studio-scrim"
              aria-label="Close side panel"
              onClick={() => { setHistoryOpen(false); setPanelOpen(false); }}
            />
          )}
          <HistorySidebar
            open={historyOpen}
            conversations={store.conversations}
            current={store.current}
            onOpen={openConversation}
            onNew={newConversation}
            onDelete={deleteConversation}
            onRename={renameConversation}
            onClose={() => setHistoryOpen(false)}
          />

          <main className="studio-main">
            <div className="studio-thread">
              {messages.length === 0 && !streamingText && (
                <div className="studio-welcome">
                  <div className="studio-welcome-head">
                    <span className="studio-welcome-badge" aria-hidden="true"><Icon name="sparkles" size={20} /></span>
                    <h2>What would you like to understand today?</h2>
                    <p>
                      {subject.trim()
                        ? `You're studying ${subject.trim()}. Pick a starting point, or type your own question below.`
                        : 'Pick a starting point below, or type your own question. Choose a subject to get sharper answers.'}
                    </p>
                  </div>
                  <SuggestedPrompts subject={subject} onPrompt={(p) => { setQuestion(p); composerFocusRef.current?.(); }} onTool={setTool} />
                </div>
              )}

              {messages.map((m, i) => (
                <MessageBubble
                  key={i}
                  message={m}
                  canRegenerate={i === lastAIIndex}
                  onFollowUp={(f) => send({ ask: f.ask, mode: f.mode })}
                  onRegenerate={regenerate}
                  onSave={(msg) => saveItem({ kind: 'explanation', title: `${subject || 'Study'} explanation`, subject, topic, body: msg.text })}
                  saved={savedTexts.has(m.text)}
                />
              ))}

              {streamingText && <MessageBubble message={{ role: 'ai', text: streamingText }} streaming />}

              {busy && !streamingText && (
                <div className="studio-thinking" role="status">
                  <span className="spinner" style={{ width: 15, height: 15, borderWidth: 2 }} /> BnexusAI is thinking…
                </div>
              )}

              {error && !busy && (
                <div className="studio-inline-error" role="alert">
                  <Icon name="alertCircle" size={16} />
                  <span>{error}</span>
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setError(''); setRequestFailed(false); regenerate(); }}>
                    <Icon name="refresh" size={13} /> Try again
                  </button>
                </div>
              )}

              <div ref={endRef} />
            </div>

            <Composer
              value={question}
              onChange={setQuestion}
              onSend={() => send()}
              onStop={stop}
              busy={busy}
              onFocusRef={composerFocusRef}
              placeholder={subject ? `Ask about ${subject}…` : 'Type your question…'}
              leading={(
                <>
                  <span className="studio-composer-field">
                    {subjects.length ? (
                      <select
                        className="studio-composer-select"
                        value={subject}
                        onChange={e => setSubject(e.target.value)}
                        aria-label="Subject"
                        title="Subject"
                      >
                        <option value="">Pick a subject…</option>
                        {subjects.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
                      </select>
                    ) : (
                      <input
                        className="studio-composer-select"
                        value={subject}
                        onChange={e => setSubject(e.target.value)}
                        placeholder="Subject"
                        aria-label="Subject"
                        title="Subject"
                      />
                    )}
                  </span>
                  <ModelSelector compact onChange={setModel} label="Model" />
                  {connectionBadge}
                  {style !== 'step' && (
                    <span className="studio-chip studio-chip-soft">
                      {STYLES.find(x => x.value === style)?.label || STYLES[0].label}
                    </span>
                  )}
                  {topic.trim() && <span className="studio-chip studio-chip-soft">Topic: {topic.trim()}</span>}
                </>
              )}
            />
            <p className="studio-footnote">AI answers are a study aid, not a replacement for your textbooks or teachers. Always check important work with your teacher.</p>
          </main>

          <ContextPanel
            open={panelOpen}
            context={context}
            grade={grade}
            onGrade={setGrade}
            topic={topic}
            onTopic={setTopic}
            difficulty={difficulty}
            onDifficulty={setDifficulty}
            style={style}
            onStyle={setStyle}
            onTool={setTool}
            saved={saved}
            onOpenSaved={setViewingSaved}
            onDeleteSaved={deleteSaved}
            insights={insights}
            onClose={() => setPanelOpen(false)}
          />
          </div>
        </>
      )}

      <ToolModal
        open={!!tool}
        tool={tool}
        context={context}
        defaultSubject={subject}
        model={model}
        onClose={() => setTool(null)}
        onSave={saveItem}
      />

      <Modal open={!!viewingSaved} onClose={() => setViewingSaved(null)} title={viewingSaved?.title || 'Saved item'} maxWidth={560}>
        {viewingSaved && <SavedView item={viewingSaved} />}
      </Modal>
    </div>
  );
}

function SavedView({ item }) {
  const cards = item.payload?.cards;
  return (
    <div className="studio-saved-view">
      <div className="studio-saved-meta">
        <span className="studio-chip">{item.kind}</span>
        {item.subject && <span className="studio-chip">{item.subject}</span>}
        {item.topic && <span className="studio-chip">{item.topic}</span>}
      </div>
      {cards?.length ? (
        <ul className="studio-saved-cards">
          {cards.map((c, i) => (
            <li key={i}><strong><Markdown inline>{c.front}</Markdown></strong><span><Markdown inline>{c.back}</Markdown></span></li>
          ))}
        </ul>
      ) : item.body ? (
        <Markdown>{item.body}</Markdown>
      ) : (
        <p className="text-muted">Nothing to show for this item.</p>
      )}
    </div>
  );
}
