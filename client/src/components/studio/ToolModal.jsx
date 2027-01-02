import { useEffect, useRef, useState } from 'react';
import api from '../../api';
import Icon from '../Icon';
import Modal from '../ui/Modal';
import Markdown from './Markdown';
import { DIFFICULTIES } from './studioUtils';

const TOOL_META = {
  quiz: { icon: 'clipboardList', title: 'AI Quiz Generator', hint: 'Multiple-choice practice, generated for your level.' },
  flashcards: { icon: 'layers', title: 'Flashcard Generator', hint: 'Revise with a deck you can flip through.' },
  explain_mistake: { icon: 'alertCircle', title: 'Explain My Mistake', hint: 'Turn a wrong answer into understanding.' },
  summarize: { icon: 'fileText', title: 'Chapter Summary', hint: 'Turn long text into clear revision points.' },
  translate: { icon: 'globe', title: 'Translate', hint: 'Translate a note or passage into another language.' },
  exam_plan: { icon: 'calendar', title: 'Exam Preparation Coach', hint: 'A practical revision plan for your exam.' },
  study_session: { icon: 'activity', title: 'Study Coach', hint: 'A guided session with checkpoints.' }
};

const TRANSLATE_LANGS = [
  { code: 'am', label: 'Amharic' },
  { code: 'om', label: 'Afaan Oromoo' },
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' }
];

function langLabel(code) {
  return TRANSLATE_LANGS.find((l) => l.code === code)?.label || code;
}

function errorText(err) {
  return err?.response?.data?.error || 'BnexusAI could not complete that. Please try again.';
}

function Field({ label, children }) {
  return <label className="studio-field"><span>{label}</span>{children}</label>;
}

export default function ToolModal({ open, tool, context, defaultSubject, model, onClose, onSave }) {
  return (
    <Modal open={open} onClose={onClose} title={TOOL_META[tool]?.title || 'Learning tool'} maxWidth={640}>
      {open && (
        <ToolBody
          key={tool}
          tool={tool}
          context={context}
          defaultSubject={defaultSubject}
          model={model}
          onClose={onClose}
          onSave={onSave}
        />
      )}
    </Modal>
  );
}

function ToolBody({ tool, context, defaultSubject, model, onClose, onSave }) {
  const subjects = context?.subjects || [];
  const [subject, setSubject] = useState(defaultSubject || subjects[0]?.name || '');
  const grade = context?.student?.grade ? String(context.student.grade) : '';
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState('Intermediate');
  const [count, setCount] = useState(6);
  const [style, setStyle] = useState('summary');
  const [text, setText] = useState('');
  const [targetLang, setTargetLang] = useState('am');
  const [question, setQuestion] = useState('');
  const [attempt, setAttempt] = useState('');
  const [expected, setExpected] = useState('');
  const [objective, setObjective] = useState('');
  const [minutes, setMinutes] = useState(45);
  const [examDate, setExamDate] = useState('');
  const [difficult, setDifficult] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [raw, setRaw] = useState('');
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    const next = context?.upcomingExams?.find(e => e.subject && e.subject.toLowerCase() === String(subject).toLowerCase());
    if (next?.date) setExamDate(String(next.date).slice(0, 10));
  }, [context, subject]);

  const run = async (endpoint, body, shaper) => {
    setBusy(true);
    setError('');
    setOffline(false);
    setResult(null);
    setRaw('');
    try {
      const res = await api.post(endpoint, { ...body, subject, grade, model });
      const data = res.data || {};
      if (data.result == null) {
        setRaw(data.raw || '');
      } else {
        setResult(shaper ? shaper(data.result) : data.result);
      }
    } catch (err) {
      if (err?.response?.data?.aiOffline) {
        setOffline(true);
        setError(errorText(err));
      } else {
        setError(errorText(err));
      }
    } finally {
      setBusy(false);
    }
  };

  const meta = TOOL_META[tool];

  return (
    <div className="studio-tool">
      <p className="studio-tool-hint">{meta?.hint}</p>

      <div className="studio-tool-form">
        {tool !== 'summarize' && tool !== 'translate' && (
          <Field label="Subject">
            {subjects.length ? (
              <select value={subject} onChange={e => setSubject(e.target.value)}>
                {subjects.map(s => <option key={s.name} value={s.name}>{s.name}</option>)}
              </select>
            ) : (
              <input value={subject} onChange={e => setSubject(e.target.value)} placeholder="e.g. Mathematics" />
            )}
          </Field>
        )}

        {tool === 'quiz' && (
          <>
            <Field label="Topic (optional)"><input value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Fractions" /></Field>
            <Field label="Difficulty">
              <select value={difficulty} onChange={e => setDifficulty(e.target.value)}>
                {DIFFICULTIES.map(d => <option key={d} value={d}>{d}</option>)}
              </select>
            </Field>
            <Field label="Questions">
              <select value={count} onChange={e => setCount(Number(e.target.value))}>
                {[4, 6, 8, 10, 15].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
          </>
        )}

        {tool === 'flashcards' && (
          <>
            <Field label="Topic (optional)"><input value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Photosynthesis" /></Field>
            <Field label="Cards">
              <select value={count} onChange={e => setCount(Number(e.target.value))}>
                {[6, 8, 10, 12, 16].map(n => <option key={n} value={n}>{n}</option>)}
              </select>
            </Field>
          </>
        )}

        {tool === 'summarize' && (
          <Field label="Text to summarise">
            <textarea rows={6} value={text} onChange={e => setText(e.target.value)} placeholder="Paste your notes or a chapter here…" />
          </Field>
        )}
        {tool === 'summarize' && (
          <Field label="Style">
            <select value={style} onChange={e => setStyle(e.target.value)}>
              <option value="summary">Summary</option>
              <option value="bullets">Bullet points</option>
              <option value="simplify">Simplify</option>
            </select>
          </Field>
        )}

        {tool === 'translate' && (
          <>
            <Field label="Text to translate">
              <textarea rows={6} value={text} onChange={e => setText(e.target.value)} placeholder="Paste the note, message or passage you want translated…" />
            </Field>
            <Field label="Translate to">
              <select value={targetLang} onChange={e => setTargetLang(e.target.value)}>
                {TRANSLATE_LANGS.map(l => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </Field>
          </>
        )}

        {tool === 'explain_mistake' && (
          <>
            <Field label="The question"><textarea rows={2} value={question} onChange={e => setQuestion(e.target.value)} placeholder="What was asked?" /></Field>
            <Field label="Your attempt"><textarea rows={2} value={attempt} onChange={e => setAttempt(e.target.value)} placeholder="What you answered" /></Field>
            <Field label="Expected answer (optional)"><input value={expected} onChange={e => setExpected(e.target.value)} placeholder="If you know it" /></Field>
          </>
        )}

        {tool === 'exam_plan' && (
          <>
            <Field label="Topics to revise"><input value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Algebra, Geometry" /></Field>
            <Field label="Areas you find difficult"><input value={difficult} onChange={e => setDifficult(e.target.value)} placeholder="e.g. word problems" /></Field>
            <Field label="Exam date (optional)"><input type="date" value={examDate} onChange={e => setExamDate(e.target.value)} /></Field>
            <Field label="Study time (minutes)"><input type="number" min="15" max="600" value={minutes} onChange={e => setMinutes(Number(e.target.value))} /></Field>
          </>
        )}

        {tool === 'study_session' && (
          <>
            <Field label="Topic"><input value={topic} onChange={e => setTopic(e.target.value)} placeholder="e.g. Quadratic equations" /></Field>
            <Field label="Your goal for this session"><input value={objective} onChange={e => setObjective(e.target.value)} placeholder="e.g. solve them confidently" /></Field>
            <Field label="Minutes"><input type="number" min="10" max="180" value={minutes} onChange={e => setMinutes(Number(e.target.value))} /></Field>
          </>
        )}
      </div>

      <div className="studio-tool-actions">
        {tool === 'quiz' ? (
          <QuizRunner
            subject={subject} topic={topic} difficulty={difficulty} count={count}
            model={model} busy={busy} setBusy={setBusy} onSaved={onSave} onDone={onClose}
          />
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => {
              if (tool === 'flashcards') return run('/studio/tools/flashcards', { topic, difficulty, count });
              if (tool === 'explain_mistake') return run('/studio/tools/explain_mistake', { question, attempt, expected });
              if (tool === 'summarize') return run('/studio/tools/summarize', { text, style });
              if (tool === 'translate') return run('/studio/tools/translate', { text, targetLang });
              if (tool === 'exam_plan') return run('/studio/tools/exam_plan', { topics: topic, difficult, examDate, minutes });
              return run('/studio/tools/study_session', { topic, objective, minutes });
            }}
          >
            {busy ? 'Working…' : 'Generate'}
          </button>
        )}
      </div>

      {error && (
        <div className="studio-tool-offline" role="alert">
          <Icon name={offline ? 'power' : 'alertCircle'} size={16} />
          <span>
            {offline
              ? 'BnexusAI is temporarily unavailable, so this tool cannot generate content right now. Your other study material is still here — try again once the service is back.'
              : error}
          </span>
        </div>
      )}

      {raw && (
        <div className="studio-tool-result">
          <p className="text-muted" style={{ fontSize: 12 }}>The model answered in an unexpected format — showing it as-is:</p>
          <Markdown>{raw}</Markdown>
        </div>
      )}

      {result && tool === 'flashcards' && <FlashcardDeck cards={result.cards} onSave={() => onSave({ kind: 'flashcards', title: `Flashcards · ${topic || subject}`, subject, topic, payload: { cards: result.cards } })} />}

      {result && (tool === 'explain_mistake' || tool === 'summarize' || tool === 'translate') && (
        <div className="studio-tool-result">
          <Markdown>{result.text}</Markdown>
          <button type="button" className="btn btn-outline btn-sm"
            onClick={() => onSave({ kind: tool === 'summarize' ? 'summary' : tool === 'translate' ? 'translation' : 'explanation', title: `${tool === 'summarize' ? 'Summary' : tool === 'translate' ? `Translation · ${langLabel(targetLang)}` : 'Mistake analysis'} · ${subject}`, subject, topic, body: result.text })}>
            <Icon name="star" size={13} /> Save to my library
          </button>
        </div>
      )}

      {result && tool === 'exam_plan' && <ExamPlan plan={result} onSave={() => onSave({ kind: 'plan', title: result.title || `Revision plan · ${subject}`, subject, topic, payload: result, body: planToText(result) })} onOpenPlanner={onClose} />}

      {result && tool === 'study_session' && <StudySession session={result} />}
    </div>
  );
}

function planToText(plan) {
  const lines = [];
  (plan.days || []).forEach(d => {
    lines.push(`${d.label}${d.focus ? ` — ${d.focus}` : ''}`);
    (d.tasks || []).forEach(t => lines.push(`  • ${t}`));
  });
  if ((plan.tips || []).length) lines.push('', 'Tips:', ...plan.tips.map(t => `  • ${t}`));
  return lines.join('\n');
}

function FlashcardDeck({ cards, onSave }) {
  const [order, setOrder] = useState(() => cards.map((_, i) => i));
  const [idx, setIdx] = useState(0);
  const [flipped, setFlipped] = useState(false);
  const [known, setKnown] = useState({});
  if (!cards.length) return <p className="text-muted">No flashcards were produced. Try a different topic.</p>;
  const card = cards[order[idx]];
  const knownCount = Object.values(known).filter(Boolean).length;

  return (
    <div className="studio-flash">
      <div className="studio-flash-progress">
        <div className="studio-flash-bar"><span style={{ width: `${(knownCount / cards.length) * 100}%` }} /></div>
        <span>{knownCount}/{cards.length} known · card {idx + 1} of {cards.length}</span>
      </div>
      <button type="button" className={`studio-flash-card${flipped ? ' is-flipped' : ''}`} onClick={() => setFlipped(f => !f)}>
        <span className="studio-flash-label">{flipped ? 'Answer' : 'Question'}</span>
        <span className="studio-flash-text"><Markdown inline>{flipped ? card.back : card.front}</Markdown></span>
        <span className="studio-flash-tap">Tap to {flipped ? 'hide' : 'reveal'}</span>
      </button>
      <div className="studio-flash-controls">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setIdx(i => (i - 1 + cards.length) % cards.length); setFlipped(false); }}>Previous</button>
        <button type="button" className={`btn btn-sm ${known[order[idx]] ? 'btn-success' : 'btn-outline'}`}
          onClick={() => setKnown(k => ({ ...k, [order[idx]]: !k[order[idx]] }))}>
          {known[order[idx]] ? 'Known' : 'Mark as Known'}
        </button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setIdx(i => (i + 1) % cards.length); setFlipped(false); }}>Next</button>
      </div>
      <div className="studio-flash-controls">
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setOrder(order.slice().sort(() => Math.random() - 0.5)); setIdx(0); setFlipped(false); }}>Shuffle</button>
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setKnown({}); setIdx(0); setFlipped(false); }}>Review Again</button>
        <button type="button" className="btn btn-outline btn-sm" onClick={onSave}><Icon name="star" size={13} /> Save deck</button>
      </div>
    </div>
  );
}

function ExamPlan({ plan, onSave }) {
  return (
    <div className="studio-tool-result">
      <h4 style={{ marginTop: 0 }}><Markdown inline>{plan.title}</Markdown></h4>
      <div className="studio-plan">
        {(plan.days || []).map((d, i) => (
          <div className="studio-plan-day" key={i}>
            <div className="studio-plan-day-head"><strong><Markdown inline>{d.label}</Markdown></strong>{d.focus && <span><Markdown inline>{d.focus}</Markdown></span>}</div>
            <ul>{d.tasks.map((t, j) => <li key={j}><Markdown inline>{t}</Markdown></li>)}</ul>
          </div>
        ))}
      </div>
      {(plan.tips || []).length > 0 && (
        <ul className="studio-plan-tips">{plan.tips.map((t, i) => <li key={i}><Markdown inline>{t}</Markdown></li>)}</ul>
      )}
      <p className="text-muted" style={{ fontSize: 12 }}>This plan is a study aid, not a guarantee. You can also build one in your Academic Planner.</p>
      <button type="button" className="btn btn-outline btn-sm" onClick={onSave}><Icon name="star" size={13} /> Save plan</button>
    </div>
  );
}

function StudySession({ session }) {
  const [revealed, setRevealed] = useState({});
  return (
    <div className="studio-tool-result">
      {session.objective && <p><strong>Goal:</strong> <Markdown inline>{session.objective}</Markdown></p>}
      {session.outline?.length > 0 && (
        <>
          <h5>Session outline</h5>
          <ol>{session.outline.map((o, i) => <li key={i}><Markdown inline>{o}</Markdown></li>)}</ol>
        </>
      )}
      {session.checkpoints?.length > 0 && (
        <>
          <h5>Checkpoints</h5>
          <div className="studio-checkpoints">
            {session.checkpoints.map((c, i) => (
              <div className="studio-checkpoint" key={i}>
                <p><Markdown inline>{c.question}</Markdown></p>
                {revealed[i] ? <p className="text-muted"><Markdown inline>{c.hint}</Markdown></p> : (
                  <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRevealed(r => ({ ...r, [i]: true }))}>Show hint</button>
                )}
              </div>
            ))}
          </div>
        </>
      )}
      {session.nextSteps?.length > 0 && (
        <>
          <h5>Recommended next steps</h5>
          <ul>{session.nextSteps.map((n, i) => <li key={i}><Markdown inline>{n}</Markdown></li>)}</ul>
        </>
      )}
    </div>
  );
}

// The inline quiz uses the existing student practice-quiz endpoints, so results
// are stored the same way as the Practice Quiz page and never touch official
// marks.
function QuizRunner({ subject, topic, difficulty, count, model, setBusy, onSaved, onDone }) {
  const [phase, setPhase] = useState('idle'); // idle | generating | take | done
  const [quiz, setQuiz] = useState(null);
  const [answers, setAnswers] = useState({});
  const [graded, setGraded] = useState(null);
  const [error, setError] = useState('');
  const timer = useRef(null);

  useEffect(() => () => clearInterval(timer.current), []);

  const poll = (id, tries = 0) => {
    api.get(`/quiz/${id}`, { silent: true }).then(res => {
      const q = res.data.quiz;
      if (q.status === 'ready' || q.status === 'completed') { setQuiz(q); setPhase('take'); setBusy(false); }
      else if (q.status === 'failed') { setError(q.error || 'The quiz could not be generated.'); setPhase('idle'); setBusy(false); }
      else if (tries > 40) { setError('This is taking longer than expected. Please try again.'); setPhase('idle'); setBusy(false); }
      else { timer.current = setTimeout(() => poll(id, tries + 1), 2000); }
    }).catch(() => { setError('We could not load the quiz.'); setPhase('idle'); setBusy(false); });
  };

  const start = async () => {
    setBusy(true); setError(''); setPhase('generating'); setGraded(null); setAnswers({});
    try {
      const diff = difficulty === 'Beginner' ? 'easy' : difficulty === 'Advanced' ? 'hard' : 'medium';
      const res = await api.post('/quiz/generate', { subject, topic: topic || subject, difficulty: diff, count, model });
      poll(res.data.quizId);
    } catch (err) {
      if (err?.response?.data?.aiOffline || err?.response?.status === 503) {
        setError('BnexusAI is temporarily unavailable, so a quiz cannot be generated right now. Try again once it is back.');
      } else {
        setError(errorText(err));
      }
      setPhase('idle'); setBusy(false);
    }
  };

  const submit = async () => {
    setBusy(true); setError('');
    try {
      const payload = Object.entries(answers).map(([questionId, selectedIndex]) => ({ questionId, selectedIndex }));
      const res = await api.post(`/quiz/${quiz._id}/submit`, { answers: payload });
      setGraded(res.data); setPhase('done'); setBusy(false);
    } catch (err) { setError(errorText(err)); setBusy(false); }
  };

  if (phase === 'idle' || phase === 'generating') {
    return (
      <>
        <button type="button" className="btn btn-primary btn-sm" disabled={phase === 'generating'} onClick={start}>
          {phase === 'generating' ? 'Generating…' : 'Generate quiz'}
        </button>
        {phase === 'generating' && <p className="text-muted" style={{ fontSize: 12, marginTop: 8 }}>BnexusAI is writing your questions — this can take a moment on a local model.</p>}
        {error && <p className="studio-tool-offline"><Icon name="alertCircle" size={15} /> {error}</p>}
      </>
    );
  }

  if (phase === 'take' && quiz) {
    return (
      <div className="studio-quiz">
        <h4>{quiz.topic || quiz.subject} quiz</h4>
        {quiz.questions.map((q, i) => (
          <div className="studio-quiz-q" key={q._id || i}>
            <p>{i + 1}. <Markdown inline>{q.questionText}</Markdown></p>
            {(q.options || []).map((opt, j) => (
              <label key={j} className={`studio-quiz-opt${answers[q._id] === j ? ' is-picked' : ''}`}>
                <input type="radio" name={`q_${q._id}`} checked={answers[q._id] === j} onChange={() => setAnswers(a => ({ ...a, [q._id]: j }))} />
                <span><Markdown inline>{opt}</Markdown></span>
              </label>
            ))}
          </div>
        ))}
        {error && <p className="studio-tool-offline"><Icon name="alertCircle" size={15} /> {error}</p>}
        <button type="button" className="btn btn-primary btn-sm" disabled={Object.keys(answers).length < quiz.questions.length} onClick={submit}>
          Submit answers
        </button>
      </div>
    );
  }

  if (phase === 'done' && graded) {
    const pct = graded.quiz?.percentage ?? 0;
    return (
      <div className="studio-quiz">
        <h4>Result: {graded.correct}/{graded.quiz?.questions?.length} correct ({pct}%)</h4>
        <p className="text-muted" style={{ fontSize: 12 }}>Practice only — this never changes your official marks.</p>
        {graded.quiz?.questions?.map((q, i) => (
          <div className="studio-quiz-q" key={q._id || i}>
            <p>{i + 1}. <Markdown inline>{q.questionText}</Markdown></p>
            {(q.options || []).map((opt, j) => {
              const cls = j === q.correctIndex ? ' is-correct' : (graded.quiz.questions[i] && answers[q._id] === j ? ' is-wrong' : '');
              return <div key={j} className={`studio-quiz-opt${cls}`}><Markdown inline>{opt}</Markdown></div>;
            })}
            {q.explanation && <p className="studio-quiz-exp"><strong>Why:</strong> <Markdown inline>{q.explanation}</Markdown></p>}
          </div>
        ))}
        <div className="studio-tool-actions">
          <button type="button" className="btn btn-outline btn-sm"
            onClick={() => onSaved({ kind: 'quiz', title: `Practice quiz · ${subject}`, subject, topic, body: `Score ${graded.correct}/${graded.quiz?.questions?.length} (${pct}%)` })}>
            <Icon name="star" size={13} /> Save result
          </button>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onDone}>Done</button>
        </div>
      </div>
    );
  }

  return null;
}
