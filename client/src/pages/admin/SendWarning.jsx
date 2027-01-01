import { useState, useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import api from '../../api';
import '../pages.css';

export default function SendWarning() {
  const [students, setStudents] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [form, setForm] = useState({ level: 'Soft', message: '', reason: '' });
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  // ?studentId= deep-links from the merged Students roster (item 1). The
  // select works on the student's human id, but a link may carry either id.
  const [searchParams] = useSearchParams();

  useEffect(() => {
    api.get('/admin/send-warning').then(res => {
      const list = res.data.students || [];
      setStudents(list);
      const pre = searchParams.get('studentId');
      if (pre) {
        const hit = list.find(s => s.studentId === pre || s._id === pre);
        if (hit) setSelectedId(hit.studentId);
      }
    }).catch(() => {}).finally(() => setLoading(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const submit = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    setSending(true);
    setError('');
    setResult(null);
    try {
      const res = await api.post('/admin/send-warning', {
        studentId: selectedId,
        level: form.level,
        message: form.message,
        reason: form.reason
      });
      setResult(res.data);
      setForm({ level: 'Soft', message: '', reason: '' });
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to send warning.');
    } finally { setSending(false); }
  };

  const picked = students.find(s => s.studentId === selectedId);

  if (loading) return <div className="spinner" />;

  return (
    <div className="page">
      <h1 className="page-title">Send Warning</h1>

      <div className="glass panel mb-4">
        <div className="filters">
          <select value={selectedId} onChange={e => { setSelectedId(e.target.value); setResult(null); setError(''); }} style={{ minWidth: 280 }} required>
            <option value="">Select a student</option>
            {students.map(s => (
              <option key={s.studentId} value={s.studentId}>{s.firstName} {s.lastName} — Grade {s.grade} {s.section} ({s.studentId})</option>
            ))}
          </select>
        </div>
      </div>

      {picked && (
        <div className="glass panel" style={{ maxWidth: 600 }}>
          <h3 className="panel-title">Warning for {picked.firstName} {picked.lastName}</h3>
          <form onSubmit={submit} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Level</label>
              <select value={form.level} onChange={e => setForm({ ...form, level: e.target.value })}>
                <option value="Soft">Soft</option>
                <option value="Strict">Strict</option>
                <option value="Final">Final</option>
                <option value="Admin Action">Admin Action</option>
              </select>
            </div>
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Message</label>
              <textarea required rows={3} value={form.message} onChange={e => setForm({ ...form, message: e.target.value })} placeholder="Warning message to the student..." />
            </div>
            <div>
              <label className="text-muted" style={{ fontSize: 12 }}>Reason</label>
              <input required value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} placeholder="Reason for warning" />
            </div>
            <button className="btn btn-danger" type="submit" disabled={sending}>{sending ? 'Sending...' : 'Send Warning'}</button>
          </form>
          {error && <div className="error-text mt-3">{error}</div>}
          {result && (
            <div className="glass mt-3" style={{ padding: 14, borderLeft: '3px solid var(--accent)' }}>
              <p className="success-text" style={{ marginBottom: 4 }}>Warning sent successfully.</p>
              {result.studentAverage !== undefined && (
                <p className="text-muted" style={{ fontSize: 13 }}>Student average score: <strong>{result.studentAverage}%</strong></p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
