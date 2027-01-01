import { useState } from 'react';
import api from '../../api';
import Icon from '../../components/Icon';
import RowMenu from '../../components/ui/RowMenu';
import { PageHead, Alert, Modal, useResource, useFlash, Loading, Empty, fmtDate } from '../../components/superadmin/ownerKit';
import '../pages.css';
import './superadminPages.css';

export default function PlatformAccounts() {
  const { flash, node: flashNode } = useFlash();
  const { data, loading, error, reload } = useResource(() => api.get('/superadmin/accounts').then((r) => r.data), []);
  const [form, setForm] = useState(null);
  const [reset, setReset] = useState(null);

  const accounts = data?.accounts || [];
  const me = data?.me;

  const remove = async (acc) => {
    try {
      await api.delete(`/superadmin/accounts/${acc._id}`);
      flash('success', `${acc.username} removed.`);
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not remove that account.');
    }
  };

  const doReset = async (acc) => {
    try {
      const res = await api.post(`/superadmin/accounts/${acc._id}/reset-password`);
      setReset(res.data);
      reload();
    } catch (err) {
      flash('error', err.response?.data?.error || 'Could not reset that password.');
    }
  };

  return (
    <>
      <PageHead title="Platform Accounts" subtitle="Other platform owners. These accounts administer the platform itself and never a school.">
        <button className="btn btn-primary btn-sm" onClick={() => setForm({})}><Icon name="plus" size={14} /> Add owner</button>
      </PageHead>

      {flashNode}
      {error && <Alert tone="error" onRetry={reload}>{error}</Alert>}

      <section className="glass panel">
        {loading && !data ? <Loading /> : accounts.length === 0 ? (
          <Empty icon="users">No owner accounts found.</Empty>
        ) : (
          <div className="table-wrap">
            <table className="data-table">
              <thead><tr><th>Owner</th><th>Username</th><th>Email</th><th>Password</th><th>Added</th><th /></tr></thead>
              <tbody>
                {accounts.map((a) => (
                  <tr key={a._id}>
                    <td style={{ fontWeight: 600 }}>
                      {a.fullName || '—'}
                      {String(a._id) === String(me) && <span className="tag tag-green" style={{ marginLeft: 8 }}>you</span>}
                    </td>
                    <td className="text-muted">@{a.username}</td>
                    <td className="text-muted">{a.email || '—'}</td>
                    <td>{a.mustChangePassword ? <span className="tag tag-amber">change required</span> : <span className="tag tag-gray">set</span>}</td>
                    <td className="text-muted">{fmtDate(a.createdAt)}</td>
                    <td style={{ textAlign: 'right' }}>
                      <RowMenu items={[
                        { label: 'Edit details', onClick: () => setForm({ account: a }) },
                        { label: 'Reset password', onClick: () => doReset(a) },
                        { label: 'Delete account', disabled: String(a._id) === String(me), onClick: () => remove(a) }
                      ]} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {form && (
        <AccountForm
          account={form.account}
          onClose={() => setForm(null)}
          onDone={(msg) => { setForm(null); flash('success', msg); reload(); }}
        />
      )}

      {reset && (
        <Modal title="Temporary password issued" onClose={() => setReset(null)}>
          <p className="text-muted" style={{ fontSize: 13.5 }}>
            Share this once with <strong>@{reset.username}</strong> over a secure channel. It is shown now only and must be changed at next sign-in.
          </p>
          <div className="temp-cred">{reset.temporaryPassword}</div>
          <div className="flex gap-2" style={{ justifyContent: 'flex-end', marginTop: 16 }}>
            <button className="btn btn-primary btn-sm" onClick={() => setReset(null)}>Done</button>
          </div>
        </Modal>
      )}
    </>
  );
}

function AccountForm({ account, onClose, onDone }) {
  const editing = Boolean(account);
  const [values, setValues] = useState(editing
    ? { fullName: account.fullName || '', email: account.email || '' }
    : { username: '', fullName: '', email: '', password: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = (k) => (e) => setValues((v) => ({ ...v, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (editing) await api.patch(`/superadmin/accounts/${account._id}`, values);
      else await api.post('/superadmin/accounts', values);
      await onDone(editing ? 'Owner updated.' : 'Owner account created.');
    } catch (err) {
      setError(err.response?.data?.error || 'Could not save that account.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title={editing ? `Edit @${account.username}` : 'Add platform owner'} onClose={onClose}>
      <form className="sa-form-row" onSubmit={submit}>
        {error && <Alert tone="error">{error}</Alert>}
        {!editing && (
          <div><label className="lb" htmlFor="ac-user">Username</label><input id="ac-user" value={values.username} onChange={set('username')} required autoFocus /></div>
        )}
        <div><label className="lb" htmlFor="ac-name">Full name</label><input id="ac-name" value={values.fullName} onChange={set('fullName')} /></div>
        <div><label className="lb" htmlFor="ac-email">Email</label><input id="ac-email" type="email" value={values.email} onChange={set('email')} /></div>
        {!editing && (
          <div><label className="lb" htmlFor="ac-pass">Temporary password</label><input id="ac-pass" type="text" value={values.password} onChange={set('password')} minLength={8} required placeholder="At least 8 characters" /></div>
        )}
        <div className="flex gap-2" style={{ justifyContent: 'flex-end' }}>
          <button type="button" className="btn btn-outline btn-sm" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </form>
    </Modal>
  );
}
