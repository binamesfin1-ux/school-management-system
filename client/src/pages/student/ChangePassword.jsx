import { useState } from 'react';
import { useNavigate, Link } from 'react-router-dom';
import api from '../../api';
import { useAuth } from '../../context/AuthContext';
import '../pages.css';

export default function StudentChangePassword() {
  const { session, setSession } = useAuth();
  const navigate = useNavigate();
  const forced = session?.must_change_password === true;
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [loading, setLoading] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    setError(''); setMsg('');
    if (newPassword !== confirm) { setError('Passwords do not match.'); return; }
    if (newPassword.length < 6) { setError('New password must be at least 6 characters.'); return; }
    setLoading(true);
    try {
      const payload = forced ? { newPassword } : { currentPassword, newPassword };
      const res = await api.post('/auth/student/change-password', payload);
      setMsg(res.data.message || 'Password updated.');
      setSession({ ...session, must_change_password: false });
      setTimeout(() => navigate('/student/dashboard'), 1200);
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to update password.');
    }
    setLoading(false);
  };

  return (
    <div className="page fade-in">
      <div className="glass panel" style={{ maxWidth: 460, margin: '0 auto' }}>
        <h2 className="page-title" style={{ marginBottom: 4 }}>{forced ? 'Set a new password' : 'Change password'}</h2>
        <p className="text-muted" style={{ fontSize: 13, marginBottom: 18 }}>
          {forced
            ? 'For your security, you must choose a personal password before continuing. Admins will never see it.'
            : 'Admins never see your password. Enter your current password to confirm it is you.'}
        </p>
        <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {!forced && (
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Current Password</label>
              <input type="password" placeholder="Current password" value={currentPassword} onChange={(e) => setCurrentPassword(e.target.value)} required />
            </div>
          )}
          <div>
            <label className="text-muted" style={{ fontSize: 12 }}>New Password</label>
            <input type="password" placeholder="Min 6 characters" value={newPassword} onChange={(e) => setNewPassword(e.target.value)} required />
          </div>
          <div>
            <label className="text-muted" style={{ fontSize: 12 }}>Confirm New Password</label>
            <input type="password" placeholder="Repeat new password" value={confirm} onChange={(e) => setConfirm(e.target.value)} required />
          </div>
          {error && <div className="error-text">{error}</div>}
          {msg && <div className="success-text">{msg}</div>}
          <button className="btn btn-primary" type="submit" disabled={loading}>
            {loading ? 'Updating...' : forced ? 'Set Password & Continue' : 'Update Password'}
          </button>
          {!forced && (
            <Link to="/student/profile" style={{ textAlign: 'center', fontSize: 13 }}>← Back to profile</Link>
          )}
        </form>
      </div>
    </div>
  );
}
