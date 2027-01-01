import { useEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../../components/Icon';
import { Spinner } from '../../../components/ui/States';
import { StatCard, SectionEmpty } from './shared';

// Where a subject stands against the target the student chose. Never a
// prediction: "reached" just means the recorded mark is at or above the target.
function stateOf(target, current) {
  if (target == null || target === '') return 'unset';
  if (current == null) return 'waiting';
  if (Number(current) >= Number(target)) return 'reached';
  return 'working';
}

function gapText(target, current) {
  if (target == null || target === '') return 'No target set';
  if (current == null) return 'Waiting for a recorded mark';
  const diff = Math.round((Number(target) - Number(current)) * 100) / 100;
  if (diff <= 0) return 'Target reached';
  return `${diff} percentage points to go`;
}

export default function Marks({ subjects = [], passMark, goals = [], progressGoals = [], loading, onSave }) {
  const [drafts, setDrafts] = useState({});
  const [touched, setTouched] = useState({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const seededSig = useRef('');

  const existingBySubject = useMemo(() => {
    const m = {};
    goals.forEach(g => {
      if (g.type === 'subject_target' && g.subject) m[String(g.subject)] = g;
    });
    return m;
  }, [goals]);

  const progressById = useMemo(() => {
    const m = {};
    progressGoals.forEach(g => { m[String(g._id)] = g; });
    return m;
  }, [progressGoals]);

  // What is already stored, so a row knows whether it has an unsaved target.
  const saved = useMemo(() => {
    const m = {};
    subjects.forEach(s => {
      const g = existingBySubject[s.subjectId];
      m[s.subjectId] = {
        id: g?._id || null,
        target: g && g.targetValue != null ? String(g.targetValue) : '',
      };
    });
    return m;
  }, [subjects, existingBySubject]);

  const sig = useMemo(() => subjects.map(s => s.subjectId).join('|'), [subjects]);

  // Offer the school pass mark as each subject's starting suggestion, once per
  // subject list, after goals and results have both loaded.
  useEffect(() => {
    if (loading || !subjects.length || seededSig.current === sig) return;
    seededSig.current = sig;
    const next = {};
    subjects.forEach(s => {
      const sv = saved[s.subjectId];
      next[s.subjectId] = { target: sv.id ? sv.target : (passMark != null ? String(passMark) : '') };
    });
    setDrafts(next);
    setTouched({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, sig, subjects]);

  const setTarget = (subjectId, value) => {
    setError('');
    setTouched(prev => ({ ...prev, [subjectId]: true }));
    setDrafts(prev => ({ ...prev, [subjectId]: { target: value } }));
  };

  const pending = (subjectId) => {
    const d = drafts[subjectId];
    const sv = saved[subjectId];
    if (!d || !sv) return false;
    return d.target !== sv.target;
  };

  const pendingIds = subjects.map(s => s.subjectId).filter(pending);
  const saveIds = pendingIds.filter(id => drafts[id].target !== '');

  const saveAll = async () => {
    if (!saveIds.length) { setError('Add a target mark before saving.'); return; }
    setSaving(true);
    setError('');
    const entries = saveIds.map(id => {
      const sv = saved[id];
      const name = subjects.find(s => s.subjectId === id)?.name || 'subject';
      const target = Number(drafts[id].target);
      if (sv.id) {
        return { id: sv.id, payload: { targetValue: target } };
      }
      return {
        id: null,
        payload: { type: 'subject_target', unit: 'score', subject: id, targetValue: target, title: `Reach ${target} in ${name}` },
      };
    });
    const ok = await onSave(entries);
    if (!ok) setError('Your targets could not be saved. Please try again.');
    setSaving(false);
  };

  if (loading && !subjects.length) return <Spinner label="Loading your subjects…" />;

  if (!subjects.length) {
    return (
      <>
        <div className="ap-section-head">
          <div>
            <h2 className="ap-section-title">Mark plan</h2>
            <p className="ap-section-sub">Set the mark you are aiming for in each subject. You choose the target — nothing is ever predicted for you.</p>
          </div>
        </div>
        <div className="ap-card">
          <SectionEmpty
            icon="award"
            title="Your subjects will appear here"
            hint="Once your class subject list is set up, you can plan a target mark for each one."
          />
        </div>
      </>
    );
  }

  const currentOf = (subjectId, fallback) => {
    const row = progressById[saved[subjectId].id];
    return row?.current ?? (fallback != null ? fallback : null);
  };

  const planned = subjects.filter(s => saved[s.subjectId].id).length;
  const targets = subjects.map(s => Number(drafts[s.subjectId]?.target)).filter(n => Number.isFinite(n) && n > 0);
  const avgTarget = targets.length ? Math.round((targets.reduce((a, b) => a + b, 0) / targets.length) * 10) / 10 : '—';
  const reached = subjects.filter(s => stateOf(saved[s.subjectId].target, currentOf(s.subjectId, s.score)) === 'reached').length;

  return (
    <>
      <div className="ap-section-head">
        <div>
          <h2 className="ap-section-title">Mark plan</h2>
          <p className="ap-section-sub">Choose the mark you want to reach in each subject, then save them together.</p>
        </div>
      </div>

      <div className="ap-stat-grid">
        <StatCard icon="award" tone="amber" value={passMark ?? '—'} label="Pass mark" hint="Your grade" />
        <StatCard icon="grad" tone="blue" value={`${planned}/${subjects.length}`} label="Subjects planned" hint="Have a target" />
        <StatCard icon="trend" tone="violet" value={avgTarget} label="Average target" hint="Across your subjects" />
        <StatCard icon="checkCircle" tone="green" value={reached} label="Targets reached" hint="From recorded marks" />
      </div>

      <div className="ap-card">
        <div className="ap-card-head">
          <div>
            <h3 className="ap-card-title"><Icon name="award" size={17} /> Target marks</h3>
            <p className="ap-card-sub">Your pass mark is filled in as a starting suggestion. Change any row, then save once.</p>
          </div>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={saveAll}
            disabled={!saveIds.length || saving}
          >
            {saving ? 'Saving…' : `Save targets${saveIds.length ? ` (${saveIds.length})` : ''}`}
          </button>
        </div>

        {error && <div className="error-text" style={{ marginBottom: 10 }}>{error}</div>}

        <div className="ap-marks">
          <div className="ap-marks-head" aria-hidden="true">
            <span>Subject</span>
            <span>Recorded</span>
            <span>Target mark</span>
          </div>

          {subjects.map(s => {
            const d = drafts[s.subjectId] || { target: '' };
            const sv = saved[s.subjectId];
            const current = currentOf(s.subjectId, s.score);
            const state = stateOf(d.target, current);
            const isPending = pending(s.subjectId);
            const isTouched = !!touched[s.subjectId];
            return (
              <div key={s.subjectId} className={`ap-mark-row${isTouched && isPending ? ' dirty' : ''}`}>
                <div className="ap-mark-subject">
                  <div className="ap-mark-name">{s.name}</div>
                  <span className={`ap-mark-state ${state}`}>{gapText(d.target, current)}</span>
                </div>

                <div className="ap-mark-cur">
                  {current == null ? <span className="ap-mark-none">No mark yet</span> : <b>{current}</b>}
                </div>

                <div className="ap-mark-target">
                  <label className="ap-mark-cell">
                    <span className="ap-mark-cell-label">Target</span>
                    <input
                      type="number"
                      min="0"
                      max="100"
                      value={d.target}
                      onChange={e => setTarget(s.subjectId, e.target.value)}
                      placeholder="Aim for"
                      aria-label={`Target mark for ${s.name}`}
                    />
                  </label>
                  {sv.id && !isPending && <span className="ap-mark-saved"><Icon name="checkCircle" size={15} /> Saved</span>}
                </div>
              </div>
            );
          })}
        </div>

        {planned > 0 && (
          <p className="ap-card-sub" style={{ marginTop: 12 }}>
            {planned} subject target{planned === 1 ? '' : 's'} saved. Open any of them from Goals to add tasks or notes.
          </p>
        )}
      </div>
    </>
  );
}
