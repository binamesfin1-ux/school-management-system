import { useEffect, useState } from 'react';
import api from '../api';
import { displayModelName } from '../modelNames';
import './bnexus.css';

// Pick a concrete model from the server's list that fits the preferred one:
// an exact match, the base name, the base prefix, or the first tag.
function resolveDefault(list, preferred) {
  const wanted = String(preferred).toLowerCase();
  const base = wanted.split(':')[0];
  return list.find(m => String(m).toLowerCase() === wanted)
    || list.find(m => String(m).toLowerCase() === base)
    || list.find(m => String(m).toLowerCase().startsWith(`${base}:`))
    || list[0]
    || preferred;
}

// Global model picker for the AI sections. The server persists the choice in the
// user's aiMemory on every change, and every AI feature (chat, tutor, lesson
// plan, translate, ...) resolves that same preference server-side, so one change
// here applies to all of BnexusAI.
export default function ModelSelector({ onChange, label = 'Model', compact = false }) {
  const [models, setModels] = useState([]);
  const [model, setModel] = useState('');

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await api.post('/bnexus', { action: 'models' });
        if (!alive) return;
        const list = res.data.models || [];
        setModels(list);
        const fallback = resolveDefault(list, res.data.defaultModel || 'gemma4:31b-cloud');
        setModel(fallback);
        if (onChange) onChange(fallback);

        const mem = await api.post('/bnexus', { action: 'load_memory' });
        if (!alive) return;
        const saved = mem.data && mem.data.memory && mem.data.memory.model;
        const known = !list.length
          || list.some(m => String(m).toLowerCase() === String(saved).toLowerCase());
        if (saved && known) {
          setModel(saved);
          if (onChange) onChange(saved);
        }
      } catch {}
    })();
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pick = (v) => {
    setModel(v);
    if (onChange) onChange(v);
    if (v) api.post('/bnexus', { action: 'set_model', model: v }).catch(() => {});
  };

  return (
    <div className={`bnexus-models${compact ? ' bnexus-models-compact' : ''}`} style={compact ? undefined : { minWidth: 220 }}>
      {!compact && <label className="ai-label">{label}</label>}
      <select
        value={model || ''}
        onChange={e => pick(e.target.value)}
        aria-label={compact ? label : undefined}
        title={compact ? `${label}: ${displayModelName(model) || 'BnexusAI'}` : undefined}
      >
        {models.length === 0 && <option value="">{displayModelName(model) || 'BnexusAI-5.6-beta4'}</option>}
        {models.map(m => <option key={m} value={m}>{displayModelName(m)}</option>)}
      </select>
    </div>
  );
}