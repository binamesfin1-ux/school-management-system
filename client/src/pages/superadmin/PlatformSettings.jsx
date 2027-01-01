import { useEffect, useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import { PageHead, Alert, useResource, useFlash, Loading, fmtDateTime } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function PlatformSettings() {
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/settings').then((r) => r.data), []);
  const { flash, node: flashNode } = useFlash();
  const [values, setValues] = useState(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState('');

  useEffect(() => {
    if (!data?.settings) return;
    const s = data.settings;
    setValues({
      siteName: s.siteName || '',
      supportEmail: s.supportEmail || '',
      supportPhone: s.supportPhone || '',
      revenueSharePct: s.revenueSharePct ?? 0,
      deductionPct: s.deductionPct ?? 0,
      maintenance: { enabled: !!s.maintenance?.enabled, message: s.maintenance?.message || '' },
      registrationOpen: { enabled: s.registrationOpen?.enabled !== false, message: s.registrationOpen?.message || '' },
      trial: { durationDays: s.trial?.durationDays ?? 14 }
    });
  }, [data]);

  if (loading && !data) return <Loading />;

  const set = (k, v) => setValues((prev) => ({ ...prev, [k]: v }));

  const save = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setSaveError('');
    try {
      await api.put('/superadmin/settings', values);
      flash('success', 'Platform settings saved.');
      reload();
    } catch (err) {
      setSaveError(err.response?.data?.error || 'Could not save the settings.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHead title="Platform Settings" subtitle="Platform-wide defaults: branding, support details, registration, maintenance mode and revenue sharing." />

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}
      {saveError && <Alert tone="error">{saveError}</Alert>}

      {values && (
        <form onSubmit={save} className="settings-grid">
          <section className="glass panel">
            <div className="panel-title">Branding & support</div>
            <div className="sa-form-row">
              <div><label className="lb" htmlFor="ps-name">Platform name</label><input id="ps-name" value={values.siteName} onChange={(e) => set('siteName', e.target.value)} /></div>
              <div><label className="lb" htmlFor="ps-email">Support email</label><input id="ps-email" type="email" value={values.supportEmail} onChange={(e) => set('supportEmail', e.target.value)} /></div>
              <div><label className="lb" htmlFor="ps-phone">Support phone</label><input id="ps-phone" value={values.supportPhone} onChange={(e) => set('supportPhone', e.target.value)} /></div>
            </div>
          </section>

          <section className="glass panel">
            <div className="panel-title">Access</div>
            <div className="sa-form-row">
              <label className="switch-row">
                <input type="checkbox" checked={values.registrationOpen.enabled} onChange={(e) => set('registrationOpen', { ...values.registrationOpen, enabled: e.target.checked })} />
                <span>School registration open</span>
              </label>
              {!values.registrationOpen.enabled && (
                <div><label className="lb" htmlFor="ps-regmsg">Message shown when closed</label><input id="ps-regmsg" value={values.registrationOpen.message} onChange={(e) => set('registrationOpen', { ...values.registrationOpen, message: e.target.value })} /></div>
              )}
              <label className="switch-row">
                <input type="checkbox" checked={values.maintenance.enabled} onChange={(e) => set('maintenance', { ...values.maintenance, enabled: e.target.checked })} />
                <span>Maintenance mode</span>
              </label>
              {values.maintenance.enabled && (
                <div><label className="lb" htmlFor="ps-maintmsg">Maintenance message</label><input id="ps-maintmsg" value={values.maintenance.message} onChange={(e) => set('maintenance', { ...values.maintenance, message: e.target.value })} /></div>
              )}
            </div>
          </section>

          <section className="glass panel">
            <div className="panel-title">Commercial</div>
            <div className="sa-form-row">
              <div><label className="lb" htmlFor="ps-rev">Revenue share (%)</label><input id="ps-rev" type="number" min="0" max="100" value={values.revenueSharePct} onChange={(e) => set('revenueSharePct', Number(e.target.value))} /></div>
              <div><label className="lb" htmlFor="ps-ded">Deduction (%)</label><input id="ps-ded" type="number" min="0" max="100" value={values.deductionPct} onChange={(e) => set('deductionPct', Number(e.target.value))} /></div>
              <div><label className="lb" htmlFor="ps-trial">Default trial length (days)</label><input id="ps-trial" type="number" min="0" value={values.trial.durationDays} onChange={(e) => set('trial', { ...values.trial, durationDays: Number(e.target.value) })} /></div>
            </div>
          </section>

          <div className="settings-actions">
            <span className="text-muted" style={{ fontSize: 12.5 }}>
              {data.settings.updatedBy ? `Last changed by ${data.settings.updatedBy} on ${fmtDateTime(data.settings.updatedAt)}` : 'No changes recorded yet.'}
            </span>
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
              <Icon name="checkCircle" size={14} /> {busy ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </form>
      )}
    </>
  );
}
