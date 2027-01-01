import { useState, useEffect, useCallback } from 'react';
import api from '../../api';
import EvidenceThumb from '../../components/EvidenceThumb';
import { labelOf, severityOf, severityTone, sourceLabel } from '../../utils/proctor';
import '../pages.css';

const DEFAULTS = {
  examId: '',
  studentId: '',
  from: '',
  to: '',
  type: '',
  source: '',
  page: 1,
  limit: 50
};

const TYPE_OPTIONS = [
  { value: '', label: 'All events' },
  { value: 'tab_switch', label: 'Switched to another tab' },
  { value: 'window_blur', label: 'Left the exam window' },
  { value: 'new_tab', label: 'Opened a new tab' },
  { value: 'tab_url_change', label: 'Visited another page' },
  { value: 'nav_attempt', label: 'Tried to leave the exam' },
  { value: 'link_click', label: 'Clicked a link' },
  { value: 'extension_missing', label: 'Proctoring extension not detected' },
  { value: 'copy', label: 'Copied' },
  { value: 'cut', label: 'Cut' },
  { value: 'paste', label: 'Pasted' },
  { value: 'shortcut', label: 'Blocked shortcut' },
  { value: 'context_menu', label: 'Right-click menu' },
  { value: 'idle', label: 'Went idle' },
  { value: 'fullscreen_exit', label: 'Left fullscreen' },
  { value: 'camera_phone', label: 'Phone detected by camera' },
  { value: 'camera_covered', label: 'Camera view covered or blocked' },
  { value: 'camera_unavailable', label: 'Camera monitoring unavailable' },
  { value: 'forced_exit', label: 'Exam app closed during the exam' },
  { value: 'admin_flag', label: 'Flagged by invigilator' }
];

const SOURCE_OPTIONS = [
  { value: '', label: 'All sources' },
  { value: 'page', label: 'Page' },
  { value: 'extension', label: 'Extension' },
  { value: 'shell', label: 'Exam app' },
  { value: 'admin', label: 'Invigilator' }
];

function EType({ type }) {
  const sev = severityOf(type);
  const { background, color } = severityTone(sev);
  return <span className="tag" style={{ background, color }}>{labelOf(type)}</span>;
}

export default function ProctorReport() {
  const [filters, setFilters] = useState(DEFAULTS);
  const [events, setEvents] = useState([]);
  const [exams, setExams] = useState([]);
  const [loading, setLoading] = useState(false);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [limit, setLimit] = useState(50);

  const fetchExams = useCallback(() => {
    api.get('/admin/exams').then(res => setExams(res.data.exams || [])).catch(() => {});
  }, []);

  const fetchReport = useCallback(() => {
    setLoading(true);
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    api.get(`/admin/proctor-report?${qs.toString()}`)
      .then(res => {
        setEvents(res.data.events || []);
        setTotal(res.data.total || 0);
        setPage(res.data.page || 1);
        setLimit(res.data.limit || 50);
      })
      .catch(() => setEvents([]))
      .finally(() => setLoading(false));
  }, [filters]);

  useEffect(() => { fetchExams(); }, [fetchExams]);
  useEffect(() => { fetchReport(); }, [fetchReport]);

  const exportCsv = async () => {
    const qs = new URLSearchParams();
    Object.entries(filters).forEach(([k, v]) => { if (v) qs.set(k, v); });
    try {
      const res = await api.get(`/admin/proctor-report.csv?${qs.toString()}`, { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'text/csv' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'proctor-report.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch {}
  };

  const update = (k, v) => setFilters(f => ({ ...f, [k]: v, page: k === 'page' ? v : 1 }));

  const pages = Math.ceil(total / limit) || 1;

  return (
    <div className="page">
      <div className="flex items-center justify-between mb-4">
        <h1 className="page-title">Exam Proctoring Report</h1>
        <button className="btn btn-sm btn-primary" onClick={exportCsv}>Export CSV</button>
      </div>

      <div className="glass panel" style={{ marginBottom: 20 }}>
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 14 }}>
          <select className="form-control" value={filters.examId} onChange={e => update('examId', e.target.value)}>
            <option value="">All exams</option>
            {exams.map(ex => <option key={ex._id} value={ex._id}>{ex.title}</option>)}
          </select>
          <input className="form-control" placeholder="Student ID" value={filters.studentId} onChange={e => update('studentId', e.target.value)} />
          <input type="date" className="form-control" value={filters.from} onChange={e => update('from', e.target.value)} />
          <input type="date" className="form-control" value={filters.to} onChange={e => update('to', e.target.value)} />
          <select className="form-control" value={filters.type} onChange={e => update('type', e.target.value)}>
            {TYPE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="form-control" value={filters.source} onChange={e => update('source', e.target.value)}>
            {SOURCE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <select className="form-control" value={filters.limit} onChange={e => update('limit', e.target.value)}>
            {[25, 50, 100, 200].map(n => <option key={n} value={n}>{n} per page</option>)}
          </select>
        </div>
      </div>

      <div className="glass panel">
        {loading ? <div className="spinner" /> : events.length === 0 ? <div className="empty">No proctoring events match your filters.</div> : (
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Exam</th>
                  <th>Student</th>
                  <th>Event</th>
                  <th>Severity</th>
                  <th>Source</th>
                  <th>Detail</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e, i) => (
                  <tr key={i}>
                    <td>{e.at ? new Date(e.at).toLocaleString() : '—'}</td>
                    <td>{e.examTitle}</td>
                    <td>
                      <div style={{ fontWeight: 600 }}>{e.name || e.studentId}</div>
                      <div className="text-muted" style={{ fontSize: 11 }}>{e.studentId}{e.grade ? ` · G${e.grade}` : ''}{e.section ? `-${e.section}` : ''}</div>
                    </td>
                    <td><EType type={e.type} /></td>
                    <td>{severityOf(e.type)}</td>
                    <td><span className="tag">{sourceLabel(e.source)}</span></td>
                    <td style={{ maxWidth: 280, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                      {e.url && <a href={e.url} target="_blank" rel="noreferrer noopener" style={{ color: 'var(--primary)' }}>{e.url}</a>}
                      {e.title && <div className="text-muted" style={{ fontSize: 11 }}>{e.title}</div>}
                      {e.keyCombo && <div className="text-muted" style={{ fontSize: 11 }}>Keys: {e.keyCombo}</div>}
                      {e.detail && <div className="text-muted" style={{ fontSize: 11 }}>{e.detail}</div>}
                      {e.evidenceUrl && <div style={{ marginTop: 6 }}><EvidenceThumb url={e.evidenceUrl} /></div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="flex items-center justify-between mt-4">
          <span className="text-muted">{total} events found</span>
          <div className="flex items-center gap-2">
            <button className="btn btn-sm btn-ghost" disabled={page <= 1} onClick={() => update('page', page-1)}>Prev</button>
            <span>Page {page} of {pages}</span>
            <button className="btn btn-sm btn-ghost" disabled={page >= pages} onClick={() => update('page', page+1)}>Next</button>
          </div>
        </div>
      </div>
    </div>
  );
}
