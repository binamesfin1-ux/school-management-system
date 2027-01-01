import { useEffect, useState } from 'react';
import api from '../../../api';
import Icon from '../../../components/Icon';
import ConfirmDialog from './ConfirmDialog';

function formatWhen(value) {
  if (!value) return 'Not tested yet';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Not tested yet';
  return date.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  });
}

function providerById(providers, id) {
  return providers.find((p) => p.id === id) || providers[0] || null;
}

export default function AISettingsPanel({ onSaved }) {
  const [data, setData] = useState(null);
  const [form, setForm] = useState({ enabled: false, provider: 'openai', model: '', baseUrl: '' });
  const [apiKey, setApiKey] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [message, setMessage] = useState(null);
  const [confirmReset, setConfirmReset] = useState(false);

  const providers = data?.providers || [];
  const meta = providerById(providers, form.provider);
  const savedKeyLast4 = data?.settings?.apiKeyLast4 || '';
  // The saved key belongs to the provider that is stored, not necessarily the
  // one selected in the form right now.
  const savedKeyIsForSelected = Boolean(data?.settings?.apiKeySet)
    && data?.settings?.provider === form.provider;
  const hasSavedKey = savedKeyIsForSelected;

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const res = await api.get('/admin/settings/ai');
        if (!alive) return;
        setData(res.data);
        const s = res.data.settings || {};
        const first = providerById(res.data.providers || [], s.provider || 'openai');
        setForm({
          enabled: Boolean(s.enabled),
          provider: s.provider || first?.id || 'openai',
          model: s.model || first?.defaultModel || '',
          baseUrl: s.baseUrl || ''
        });
      } catch (error) {
        if (!alive) return;
        setMessage({
          type: 'error',
          text: error.response?.data?.error || 'The AI provider settings could not be loaded.'
        });
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => { alive = false; };
  }, []);

  async function refreshData() {
    try {
      const res = await api.get('/admin/settings/ai');
      setData(res.data);
      return res.data;
    } catch {
      return null;
    }
  }

  function changeProvider(id) {
    const next = providerById(providers, id);
    setForm((current) => ({
      ...current,
      provider: id,
      model: next?.defaultModel || '',
      baseUrl: next?.requiresBaseUrl ? (current.baseUrl || next.defaultBaseUrl || '') : ''
    }));
    setMessage(null);
  }

  async function save() {
    setSaving(true);
    setMessage(null);
    try {
      const res = await api.put('/admin/settings/ai', {
        enabled: form.enabled,
        provider: form.provider,
        model: form.model,
        baseUrl: form.baseUrl,
        apiKey: apiKey.trim() ? apiKey.trim() : undefined
      });
      const saved = res.data.settings || {};
      setData((previous) => (previous ? { ...previous, settings: saved } : previous));
      setForm((current) => ({ ...current, enabled: saved.enabled }));
      setApiKey('');
      setMessage({ type: 'success', text: saved.enabled ? 'Saved. This school now uses its own AI provider.' : 'Saved. This school uses the platform fallback.' });
      onSaved?.('AI provider', res.data.savedAt);
      // Refresh the effective-provider card (it may now be the school key).
      await refreshData();
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.response?.data?.error || 'The AI provider settings could not be saved.'
      });
    } finally {
      setSaving(false);
    }
  }

  async function test() {
    setTesting(true);
    setMessage(null);
    try {
      const res = await api.post('/admin/settings/ai/test', {
        provider: form.provider,
        model: form.model,
        baseUrl: form.baseUrl,
        apiKey: apiKey.trim() ? apiKey.trim() : undefined
      });
      setMessage({
        type: res.data.ok ? 'success' : 'error',
        text: res.data.ok
          ? `${res.data.message} Answered in ${res.data.latencyMs} ms.`
          : res.data.message || 'The provider did not answer.'
      });
      // The server records the outcome for a saved configuration; pull the
      // timestamp back so the "Last test" fact is current without a reload.
      await refreshData();
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.response?.data?.error || 'The connection test failed.'
      });
    } finally {
      setTesting(false);
    }
  }

  async function resetToFallback() {
    setResetting(true);
    setMessage(null);
    try {
      const res = await api.delete('/admin/settings/ai');
      const settings = res.data.settings || {};
      setData((previous) => (previous ? { ...previous, settings } : previous));
      setForm((current) => ({ ...current, enabled: false }));
      setApiKey('');
      setConfirmReset(false);
      setMessage({ type: 'success', text: 'The school key was removed. AI features use the platform fallback again.' });
      onSaved?.('AI provider', res.data.savedAt);
      await refreshData();
    } catch (error) {
      setMessage({
        type: 'error',
        text: error.response?.data?.error || 'The school provider could not be removed.'
      });
    } finally {
      setResetting(false);
    }
  }

  if (loading) {
    return (
      <section className="set-section" aria-busy="true">
        <div className="set-card">
          <div className="set-card-head"><div><h3>AI provider</h3><p>Loading…</p></div></div>
        </div>
      </section>
    );
  }

  const ollama = data?.ollama || {};
  const effective = data?.effective || { label: 'Platform fallback', model: ollama.model || '—', source: 'ollama' };

  return (
    <section className="set-section" aria-labelledby="set-ai-title">
      <header className="set-section-head">
        <div>
          <span className="set-eyebrow">BnexusAI infrastructure</span>
          <h2 id="set-ai-title">AI provider</h2>
          <p>
            By default every school uses the shared platform Ollama model. You can give this school
            its own provider and API key, so its AI usage is billed to your account.
          </p>
        </div>
        <span className="set-pill set-pill-lock"><Icon name="lock" size={13} /> Director only</span>
      </header>

      <div className="set-card">
        <div className="set-card-head">
          <div>
            <h3>Currently answering</h3>
            <p>The provider every BnexusAI feature in this school uses right now.</p>
          </div>
          <span className={`set-pill ${effective.source === 'school' ? 'set-pill-success' : 'set-pill-neutral'}`}>
            {effective.source === 'school' ? 'School key' : 'Platform fallback'}
          </span>
        </div>
        <dl className="set-facts">
          <div>
            <dt>Provider</dt>
            <dd>{effective.label}</dd>
          </div>
          <div>
            <dt>Model</dt>
            <dd className="set-mono">{effective.model}</dd>
          </div>
          <div>
            <dt>Shared fallback</dt>
            <dd>{ollama.model || 'qwen3.5:4b'} via Ollama</dd>
          </div>
          <div>
            <dt>Last test</dt>
            <dd>{formatWhen(data?.settings?.lastTestedAt)}</dd>
          </div>
        </dl>
        {data?.settings?.lastTestStatus === 'failed' && data?.settings?.lastTestMessage && (
          <div className="set-inline-message set-inline-warning" style={{ marginTop: 10 }}>
            Last test failed: {data.settings.lastTestMessage}
          </div>
        )}
      </div>

      <div className="set-card">
        <div className="set-card-head">
          <div>
            <h3>School provider</h3>
            <p>Turn this on to stop using the shared platform model for this school.</p>
          </div>
          <label className="set-checkbox-label">
            <input
              type="checkbox"
              checked={form.enabled}
              onChange={(event) => { setForm({ ...form, enabled: event.target.checked }); setMessage(null); }}
            />
            Use this school&apos;s provider
          </label>
        </div>

        <div className="set-form-grid">
          <label className="set-form-grow">
            Provider
            <select value={form.provider} onChange={(event) => changeProvider(event.target.value)}>
              {providers.map((p) => (
                <option key={p.id} value={p.id}>{p.label}</option>
              ))}
            </select>
          </label>

          <label className="set-form-grow">
            Model
            <input
              type="text"
              value={form.model}
              placeholder={meta?.defaultModel || 'model name'}
              list={`ai-model-suggestions-${form.provider}`}
              onChange={(event) => { setForm({ ...form, model: event.target.value }); setMessage(null); }}
            />
            <datalist id={`ai-model-suggestions-${form.provider}`}>
              {(meta?.models || []).map((m) => <option key={m} value={m} />)}
            </datalist>
          </label>

          <label className="set-form-grow">
            API key
            <input
              type="password"
              autoComplete="new-password"
              value={apiKey}
              placeholder={hasSavedKey ? `Saved — ending ${savedKeyLast4 || '••••'} (leave blank to keep)` : (meta?.keyHint || 'paste your API key')}
              onChange={(event) => { setApiKey(event.target.value); setMessage(null); }}
            />
          </label>

          <label className="set-form-grow">
            Base URL {meta?.requiresBaseUrl ? '' : '(optional)'}
            <input
              type="url"
              value={form.baseUrl}
              placeholder={meta?.defaultBaseUrl || 'https://your-gateway.example/v1'}
              onChange={(event) => { setForm({ ...form, baseUrl: event.target.value }); setMessage(null); }}
            />
            <small>
              {meta?.requiresBaseUrl
                ? 'Required for a custom OpenAI-compatible gateway.'
                : `Leave blank to use ${meta?.defaultBaseUrl || 'the provider default'}.`}
            </small>
          </label>
        </div>

        <div className="set-action-row" style={{ marginTop: 12 }}>
          <button type="button" className="btn btn-primary btn-sm" disabled={saving || testing} onClick={save}>
            {saving ? 'Saving…' : 'Save provider'}
          </button>
          <button type="button" className="btn btn-outline btn-sm" disabled={testing || saving} onClick={test}>
            {testing ? 'Testing…' : 'Test connection'}
          </button>
          {(hasSavedKey || data?.settings?.enabled) && (
            <button
              type="button"
              className="btn btn-ghost btn-sm set-danger-text"
              disabled={resetting || saving || testing}
              onClick={() => setConfirmReset(true)}
            >
              <Icon name="trash" size={15} />
              Reset to platform fallback
            </button>
          )}
          {meta?.keyUrl && (
            <a className="set-link" href={meta.keyUrl} target="_blank" rel="noreferrer">
              Get a {meta.label} key
            </a>
          )}
        </div>

        {message && (
          <div className={`set-inline-message ${message.type}`} role="status" style={{ marginTop: 10 }}>
            {message.text}
          </div>
        )}

        <div className="set-inline-message" style={{ marginTop: 12 }}>
          <Icon name="shield" size={13} /> The key is encrypted before it is stored and is never shown
          again after saving. Only a director of this school can see or change it.
        </div>
      </div>

      <ConfirmDialog
        open={confirmReset}
        title="Reset to the platform fallback?"
        confirmLabel="Remove school key"
        tone="danger"
        busy={resetting}
        onCancel={() => setConfirmReset(false)}
        onConfirm={resetToFallback}
      >
        <p>
          This deletes this school&apos;s saved provider key. Every AI feature will use the shared
          platform Ollama model again until a new key is saved.
        </p>
      </ConfirmDialog>
    </section>
  );
}
